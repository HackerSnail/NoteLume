// eval.rs —— 求值器：作用域栈 + 调用解析 + 错误降级
//
// 调用解析顺序：用户作用域（变量 / lambda / 函数）→ 内置表（stdlib 注册）→ 未知名诊断。
// 错误模型：任何单点失败先记诊断、再返回 Err(())；调用方（eval_block）把该调用的原始源文本
// （CallNode.src）作为输出降级——文档其余部分照常求值，Err 载荷不带消息，消息全在诊断数组。
// 特殊形式（function / var / if / ifnot / let）需要惰性求值 body，在此分派，不能出现在链式中间。

use std::collections::HashMap;

use super::ast::{Block, CallNode, CallSeg, InlineSeg};
use super::parser::parse_document;
use super::value::Value;

/// 递归深度上限：超限出诊断（不栈溢出）
const MAX_DEPTH: usize = 128;

#[derive(Debug, Clone, PartialEq)]
pub struct Diagnostic {
    pub line: u32,
    pub message: String,
}

pub type BuiltinFn = fn(&mut Evaluator, &BuiltinCall) -> Result<Value, String>;

/// 内置函数注册项。lambda_args 声明哪些实参位是内联 lambda（`{x: .x::f}` 形态）：
/// 条目是具名参数名（如 "filter"）或 "pos:N"（第 N 个位置实参，0 起始、含链式注入的首参）。
/// 声明由被调函数决定（Kotlin 按参数类型标注解析，同思路）——普通文本实参不受
/// "Note: xxx" 这类形似参数头的内容影响。
pub struct Builtin {
    pub f: BuiltinFn,
    pub lambda_args: &'static [&'static str],
}

impl Clone for Builtin {
    fn clone(&self) -> Self {
        Builtin { f: self.f, lambda_args: self.lambda_args }
    }
}

/// 内置函数的实参视图：eval 层已全部求值——链式注入的首参排在 pos 最前，
/// 具名实参（`by:{2}`）单列。builtin 不接触原始 raw。
/// body 是调用的块参数（`.filetree` + 缩进列表用）；常规函数忽略它。
pub struct BuiltinCall<'a> {
    pub name: &'a str,
    pub pos: Vec<Value>,
    pub named: Vec<(String, Value)>,
    pub body: Option<Vec<Block>>,
}

pub struct Evaluator {
    /// 作用域栈：栈顶是当前作用域
    scopes: Vec<HashMap<String, Value>>,
    builtins: HashMap<String, Builtin>,
    pub diagnostics: Vec<Diagnostic>,
    depth: usize,
    /// 文档所在目录（qd_eval 传入）：Data 模块文件类函数相对它解析；None = 无落盘文档，IO 函数诊断降级
    pub doc_dir: Option<std::path::PathBuf>,
    pub source: Option<Box<dyn super::io::FileSource>>,
    /// 当前语言（doclang 设置；.localize 查表用它），默认 en
    pub locale: String,
    /// 本地化表：表名 → [(语言 tag, [(键, 值)])]。localization 模块注册，std 内置表启动即有
    pub loc_tables: HashMap<String, Vec<(String, Vec<(String, String)>)>>,
    /// 参考文献库：每次 .bibliography 调用追加一份（key 保序）
    pub bibs: Vec<Vec<(String, Vec<(String, String)>)>>,
    /// .cite 的实参按键出现顺序记录，文档求值完后统一解析编号（编号取决于 .bibliography 的条目顺序）
    pub cites: Vec<Vec<String>>,
    /// 图（mermaid / xychart）编号计数
    pub figures: usize,
    /// .numbered 的计数分组：key → 当前序号
    pub num_counters: HashMap<String, usize>,
    /// 交叉引用账本：ref id → 引用文本（编号已按格式串渲染；.numbered / 图 / 标题登记，.ref 解析）
    pub numbered: Vec<(String, String)>,
    /// .numbering 的格式串：类别（headings / figures / tables / 自定义 key）→ 模板
    pub numbering: HashMap<String, String>,
    /// .nonumbering 关闭全部编号
    pub numbering_off: bool,
    /// 表题注计数（postprocess 的表格趟用）
    pub tables: usize,
    /// .ref 的 id 按调用顺序记录，出口统一解析
    pub refs: Vec<String>,
    /// 可加载库目录（Libraries/，阶段 4）：include {名} 按文件名 stem 精确匹配 .qd 文件
    pub libs_dir: Option<std::path::PathBuf>,
    /// 包缓存目录（app data/qd-packages）：include {@scope/name:version} 只读本地缓存，
    /// 安装走 qd_package_install 命令显式进行（打开陌生文档不自动下载执行远端代码）
    pub packages_dir: Option<std::path::PathBuf>,
    /// 本次求值里已加载的库名（libraries 查询回显）
    pub loaded_libs: Vec<String>,
}

impl Evaluator {
    pub fn new(builtins: HashMap<String, Builtin>, doc_dir: Option<std::path::PathBuf>) -> Self {
        Evaluator {
            scopes: vec![HashMap::new()],
            builtins,
            diagnostics: Vec::new(),
            depth: 0,
            doc_dir,
            source: None,
            locale: "en".to_string(),
            loc_tables: HashMap::new(),
            bibs: Vec::new(),
            cites: Vec::new(),
            figures: 0,
            num_counters: HashMap::new(),
            numbered: Vec::new(),
            numbering: HashMap::new(),
            numbering_off: false,
            tables: 0,
            refs: Vec::new(),
            libs_dir: None,
            packages_dir: None,
            loaded_libs: Vec::new(),
        }
    }

    /// 某名字当前是否可调用（用户作用域或内置表）——functionexists 用，与 eval_call 的解析同一口径
    pub fn has_function(&self, name: &str) -> bool {
        self.lookup(name).is_some() || self.builtins.contains_key(name)
    }

    /// 取用户作用域里的值（.extend 查目标函数用；内置表不在作用域里，调用方自行判断）
    pub fn lookup_value(&self, name: &str) -> Option<Value> {
        self.lookup(name).cloned()
    }

    /// 用户作用域定义（.extend 注册包装函数用）
    pub fn define_value(&mut self, name: &str, value: Value) {
        self.define(name, value);
    }

    /// lambda 块参数表解析（.extend 取扩展体参数行用）：首行 `a b?:` 为参数表，无头 = 零参
    pub fn lambda_params_pub(body: &[Block]) -> (Vec<String>, Vec<Block>) {
        let (params, rest) = Evaluator::lambda_params(body, false);
        (params, rest.to_vec())
    }

    /// 内置函数名清单（libfunctions 用）
    pub fn builtin_names(&self) -> Vec<String> {
        self.builtins.keys().cloned().collect()
    }

    /// 隔离求值：声明（var / function）落在临时作用域，求值完丢弃（include 的 scope / subdocument 档）
    pub fn eval_isolated(&mut self, blocks: &[Block]) -> Result<Value, ()> {
        self.push_scope();
        let r = self.eval_blocks(blocks);
        self.pop_scope();
        r
    }

    fn push_scope(&mut self) {
        self.scopes.push(HashMap::new());
    }

    fn pop_scope(&mut self) {
        self.scopes.pop();
    }

    fn define(&mut self, name: &str, value: Value) {
        self.scopes.last_mut().unwrap().insert(name.to_string(), value);
    }

    fn lookup(&self, name: &str) -> Option<&Value> {
        for scope in self.scopes.iter().rev() {
            if let Some(v) = scope.get(name) {
                return Some(v);
            }
        }
        None
    }

    fn diag(&mut self, line: usize, message: String) {
        self.diagnostics.push(Diagnostic { line: line as u32, message });
    }

    /// 整篇文档求值：块输出按行拼接，最终 trim（定义类调用静默，文档首尾不留空行）
    pub fn run_document(&mut self, blocks: &[Block]) -> String {
        let parts: Vec<String> = blocks
            .iter()
            .map(|b| match b {
                Block::Text(t) => t.clone(),
                Block::Inline(segs) => self.eval_inline(segs),
                Block::Call(c) => match self.eval_call(c) {
                    Ok(v) => v.to_output().trim().to_string(),
                    Err(()) => c.src.clone(), // 降级：原文原样
                },
            })
            .collect();
        parts.join("\n").trim().to_string()
    }

    /// 行内片段求值：文本原样、调用结果拼接（不 trim——嵌入句中）；失败降级调用原文
    pub fn eval_inline(&mut self, segs: &[InlineSeg]) -> String {
        let mut out = String::new();
        for seg in segs {
            match seg {
                InlineSeg::Str(s) => out.push_str(s),
                InlineSeg::Call(c) => match self.eval_call(c) {
                    Ok(v) => out.push_str(&v.to_output()),
                    Err(()) => out.push_str(&c.src),
                },
            }
        }
        out
    }

    /// 实参求值：raw 里可能是指令（`.n`、跨行块），可能是字面量（数字 / yes|no / 区间 / 文本）
    fn eval_raw(&mut self, raw: &str) -> Result<Value, ()> {
        let trimmed = raw.trim();
        if trimmed.starts_with('.') {
            // 实参本身是调用：当子文档解析求值。
            // 恰好一个调用时直接取它的返回值——文本往返会把 Dict / List / Range 丢成字符串
            //（.size {.d} 拿到的是 JSON 文本），结构类型过不了一手。
            let blocks = parse_document(trimmed);
            if blocks.len() == 1 {
                if let Block::Call(c) = &blocks[0] {
                    return self.eval_call(c);
                }
            }
            let mut parts: Vec<String> = Vec::new();
            for b in &blocks {
                match b {
                    Block::Text(t) => parts.push(t.clone()),
                    Block::Inline(segs) => parts.push(self.eval_inline(segs)),
                    Block::Call(c) => match self.eval_call(c) {
                        Ok(v) => parts.push(v.to_output().trim().to_string()),
                        Err(()) => parts.push(c.src.clone()),
                    },
                }
            }
            let text = parts.join("\n");
            return Ok(infer_literal_like(&text));
        }
        Ok(infer_literal_like(trimmed))
    }

    /// 调用链求值：head 先行，链上每段以前一结果作为第一个位置参数
    pub fn eval_call(&mut self, node: &CallNode) -> Result<Value, ()> {
        if self.depth >= MAX_DEPTH {
            self.diag(node.line, format!("递归过深（超过 {} 层）", MAX_DEPTH));
            return Err(());
        }
        self.depth += 1;
        let r = self.eval_call_inner(node);
        self.depth -= 1;
        r
    }

    fn eval_call_inner(&mut self, node: &CallNode) -> Result<Value, ()> {
        // 特殊形式：function / var / if / ifnot / let 只能在首段且不能带链（需要惰性 body）；
        // foreach / repeat 例外——`.range {1} {3}::foreach` 是 Quarkdown 的惯用形态，
        // 链上注入的可迭代 / 次数作为它们的实参。
        const LAZY: [&str; 5] = ["function", "var", "if", "ifnot", "let"];
        if LAZY.contains(&node.head.name.as_str()) {
            if !node.chain.is_empty() {
                self.diag(node.line, format!(".{} 不能出现在链式调用中间", node.head.name));
                return Err(());
            }
            return match node.head.name.as_str() {
                "function" => self.eval_function(node),
                "var" => self.eval_var(node),
                "if" => self.eval_if(node, false),
                "ifnot" => self.eval_if(node, true),
                _ => self.eval_let(node),
            };
        }

        let mut current: Option<Value> = None;
        let mut segs: Vec<&CallSeg> = vec![&node.head];
        for seg in &node.chain {
            segs.push(seg);
        }
        for (idx, seg) in segs.iter().enumerate() {
            let is_last = idx == segs.len() - 1;
            // 链上的 foreach / repeat：注入值即实参（`.range {1} {3}::foreach` 惯用形态）
            if seg.name == "foreach" {
                let (mut pos, _) = self.eval_seg_args(seg, current.take(), &[])?;
                if pos.is_empty() {
                    self.diag(node.line, ".foreach 缺少可迭代实参".to_string());
                    return Err(());
                }
                let v = pos.remove(0);
                let items = match v.as_items() {
                    Some(it) => it,
                    None => {
                        self.diag(node.line, ".foreach 实参不可迭代".to_string());
                        return Err(());
                    }
                };
                let body = node.body.clone().unwrap_or_default();
                current = Some(self.run_foreach(items, &body)?);
                continue;
            }
            if seg.name == "repeat" {
                let (mut pos, _) = self.eval_seg_args(seg, current.take(), &[])?;
                if pos.is_empty() {
                    self.diag(node.line, ".repeat 缺少次数".to_string());
                    return Err(());
                }
                let v = pos.remove(0);
                let times = match v.as_num() {
                    Some(n) => n,
                    None => {
                        self.diag(node.line, ".repeat 实参必须是数字".to_string());
                        return Err(());
                    }
                };
                let body = node.body.clone().unwrap_or_default();
                current = Some(self.run_repeat(times, &body)?);
                continue;
            }
            // 裸 .super（无实参）：透传当前扩展调用的实参给原函数（Kotlin ExtensionFunction
            // 的参数沿袭口径——`.super::uppercase` 不重写实参也能拿到原值）。显式实参走普通路径。
            if seg.name == "super" && seg.args.is_empty() {
                if let (Some(base), Some(sargs)) = (self.lookup("super").cloned(), self.lookup("super_args").cloned()) {
                    let items = sargs.as_items().unwrap_or_default();
                    current = Some(match base {
                        Value::Builtin(bname) => {
                            let f = self.builtins.get(&bname).map(|b| b.f).ok_or_else(|| {
                                self.diag(node.line, format!("内置函数 .{} 不存在", bname));
                                ()
                            })?;
                            let call = BuiltinCall { name: &bname, pos: items, named: Vec::new(), body: node.body.clone() };
                            f(self, &call).map_err(|e| {
                                self.diag(node.line, e);
                            })?
                        }
                        other => self.invoke_value(other, &items, node, true)?,
                    });
                    continue;
                }
            }
            // 目标解析（只读先行）：用户作用域优先；builtin 的 lambda_args 声明
            // 决定哪些实参位按内联 lambda 解析，必须在实参求值前知道。
            let user_target = self.lookup(&seg.name).cloned();
            // .super 指向内置函数（.extend 包装内置的产物）：按内置表原路求值，
            // 保留具名实参与 lambda 实参解析（对齐 Kotlin 的 ExtensionFunction 透传）
            if matches!(user_target, Some(Value::Builtin(ref b)) if self.builtins.contains_key(b)) {
                if let Some(Value::Builtin(ref bname)) = user_target {
                    let (f, lambda_args) = match self.builtins.get(bname) {
                        Some(b) => (b.f, b.lambda_args),
                        None => unreachable!(),
                    };
                    let (pos, named) = self.eval_seg_args(seg, current.take(), lambda_args)?;
                    let call = BuiltinCall { name: bname, pos, named, body: node.body.clone() };
                    current = Some(f(self, &call).map_err(|e| {
                        self.diag(node.line, e);
                    })?);
                    continue;
                }
            }
            let builtin = if user_target.is_none() {
                self.builtins.get(&seg.name).map(|b| (b.f, b.lambda_args))
            } else {
                None
            };
            match (user_target, builtin) {
                (Some(v), _) => {
                    let (pos, _) = self.eval_seg_args(seg, current.take(), &[])?;
                    current = Some(self.invoke_value(v, &pos, node, is_last)?);
                }
                (None, Some((f, lambda_args))) => {
                    let (pos, named) = self.eval_seg_args(seg, current.take(), lambda_args)?;
                    let call = BuiltinCall { name: &seg.name, pos, named, body: node.body.clone() };
                    current = Some(f(self, &call).map_err(|e| {
                        self.diag(node.line, e);
                    })?);
                }
                (None, None) => {
                    self.diag(node.line, format!("未知函数 .{}", seg.name));
                    return Err(());
                }
            }
        }
        Ok(current.unwrap_or(Value::None))
    }

    /// 实参求值：链式注入的前值排在位置实参最前，具名单列。
    /// lambda_args 命中的实参位不按文本求值，而是解析成内联 lambda（Value::Lambda）。
    fn eval_seg_args(
        &mut self,
        seg: &CallSeg,
        prev: Option<Value>,
        lambda_args: &'static [&'static str],
    ) -> Result<(Vec<Value>, Vec<(String, Value)>), ()> {
        let mut pos: Vec<Value> = Vec::new();
        let mut named: Vec<(String, Value)> = Vec::new();
        if let Some(prev) = prev {
            pos.push(prev);
        }
        for a in seg.args.iter() {
            let is_lambda = match &a.name {
                Some(n) => lambda_args.iter().any(|s| s == n),
                None => lambda_args.iter().any(|s| *s == format!("pos:{}", pos.len())),
            };
            let v = if is_lambda {
                parse_lambda_raw(&a.raw)
            } else {
                self.eval_raw(&a.raw)?
            };
            match &a.name {
                Some(n) => named.push((n.clone(), v)),
                None => pos.push(v),
            }
        }
        Ok((pos, named))
    }

    /// 调用一个已解析的值：lambda 调用（绑参 / 变量重绑定）、扩展函数，其余值原样返回
    fn invoke_value(&mut self, value: Value, args: &[Value], node: &CallNode, is_last: bool) -> Result<Value, ()> {
        if let Value::Extended { params, body, cond, base } = &value {
            // 扩展函数调用：作用域里 .super 指向原函数、.super 的裸调用透传本次实参；
            // where: 条件不满足时透明回落原函数（Kotlin ExtensionFunction 同语义）
            let args = args.to_vec();
            self.push_scope();
            self.define("super", (**base).clone());
            self.define("super_args", Value::List(args.clone()));
            let run = match cond {
                Some(c) => match self.call_lambda(c, &args, node.line)?.as_bool() {
                    Some(b) => b,
                    None => {
                        self.pop_scope();
                        self.diag(node.line, ".extend 的 where: 条件必须是布尔（yes / no）".to_string());
                        return Err(());
                    }
                },
                None => true,
            };
            if !run {
                self.pop_scope();
                return self.invoke_value((**base).clone(), &args, node, true);
            }
            let r = self.bind_and_run(params, body, &args, node);
            self.pop_scope();
            return r;
        }
        let (params, body) = match &value {
            Value::Lambda { params, body } => (params.clone(), body.clone()),
            other => {
                // 非 lambda 值带参调用 = 变量重赋值（`.myvar {newvalue}`，Quarkdown 同语义，静默无输出）
                if !args.is_empty() && is_last {
                    self.define(&node.head.name, args[0].clone());
                    return Ok(Value::None);
                }
                return Ok(other.clone());
            }
        };
        if params.is_empty() && !args.is_empty() && is_last {
            // 无参 lambda（.var 定义的变量）带一个实参 = 重绑定（`.myvar {newvalue}`）
            self.define(&node.head.name, args[0].clone());
            return Ok(args[0].clone());
        }
        self.push_scope();
        let r = self.bind_and_run(&params, &body, args, node);
        self.pop_scope();
        r
    }

    /// 调用 lambda 值（builtin 拿到的 lambda 实参）：绑参求值 body；非 lambda 原样返回。
    /// 诊断落在传入的 line 上（哑节点只为了进 bind_and_run 的报错通道）。
    pub fn call_lambda(&mut self, value: &Value, args: &[Value], line: usize) -> Result<Value, ()> {
        let (params, body) = match value {
            Value::Lambda { params, body } => (params.clone(), body.clone()),
            other => return Ok(other.clone()),
        };
        let node = CallNode {
            head: CallSeg { name: String::new(), args: Vec::new() },
            chain: Vec::new(),
            body: None,
            line,
            src: String::new(),
        };
        self.push_scope();
        let r = self.bind_and_run(&params, &body, args, &node);
        self.pop_scope();
        r
    }

    /// 调用块参数 lambda（builtin 的 body 是 lambda 体，首行参数表、无头隐式 .1）：
    /// .numbered 一类把编号喂给 body 的函数用。
    pub fn call_block(&mut self, body: &[Block], args: &[Value], line: usize) -> Result<Value, ()> {
        let (params, rest) = Evaluator::lambda_params(body, true);
        let node = CallNode {
            head: CallSeg { name: String::new(), args: Vec::new() },
            chain: Vec::new(),
            body: None,
            line,
            src: String::new(),
        };
        self.push_scope();
        let r = self.bind_and_run(&params, rest, args, &node);
        self.pop_scope();
        r
    }

    /// 绑定参数并求值 lambda 体
    fn bind_and_run(&mut self, params: &[String], body: &[Block], args: &[Value], node: &CallNode) -> Result<Value, ()> {
        // lambda 解构（Kotlin Destructuring）：参数表多于一个、实参只有一个二元组 / 列表时按位置拆包
        // （字典经 as_items 迭代出的就是 [键, 值] 对，.foreach {.dict} key value: 与
        //   .sorted by:{name value: …} 都吃这条）
        let args: Vec<Value> = if params.len() > 1 && args.len() == 1 {
            match &args[0] {
                Value::List(items) if items.len() >= params.len() => items.clone(),
                _ => args.to_vec(),
            }
        } else {
            args.to_vec()
        };
        for (i, p) in params.iter().enumerate() {
            let optional = p.ends_with('?');
            let name = p.trim_end_matches('?');
            match args.get(i) {
                Some(v) => self.define(name, v.clone()),
                None => {
                    if optional {
                        self.define(name, Value::None);
                    } else {
                        self.diag(node.line, format!("缺少参数 .{}", name));
                        return Err(());
                    }
                }
            }
        }
        if args.len() > params.len() {
            self.diag(node.line, format!("多出 {} 个实参，已忽略", args.len() - params.len()));
        }
        self.eval_blocks(body)
    }

    /// 求值一组块（函数体 / 块参数），输出按行拼接；内层调用失败降级原文继续
    pub fn eval_blocks(&mut self, blocks: &[Block]) -> Result<Value, ()> {
        let parts: Vec<String> = blocks
            .iter()
            .map(|b| match b {
                Block::Text(t) => t.clone(),
                Block::Inline(segs) => self.eval_inline(segs),
                Block::Call(c) => match self.eval_call(c) {
                    Ok(v) => v.to_output().trim().to_string(),
                    Err(()) => c.src.clone(),
                },
            })
            .collect();
        Ok(Value::Markdown(parts.join("\n")))
    }

    /// lambda 体首块的参数表：`to from?:` → ["to", "from?"]。
    /// `allow_implicit`：真时无参数表视为隐式首参 `.1`（foreach 的迭代 lambda）；
    /// .function / .let 的 body 无参数行就是零参（函数没写参数就无参可绑）。
    fn lambda_params(body: &[Block], allow_implicit: bool) -> (Vec<String>, &[Block]) {
        if let Some(Block::Text(t)) = body.first() {
            let line = t.trim();
            if let Some(head) = line.strip_suffix(':') {
                let tokens: Vec<&str> = head.split_whitespace().collect();
                let ok = !tokens.is_empty()
                    && tokens.iter().all(|w| {
                        let core = w.trim_end_matches('?');
                        !core.is_empty() && core.chars().all(|c| c.is_alphanumeric() || c == '_')
                    });
                if ok {
                    return (tokens.iter().map(|w| w.to_string()).collect(), &body[1..]);
                }
            }
        }
        if allow_implicit {
            (vec!["1".to_string()], body)
        } else {
            (Vec::new(), body)
        }
    }

    fn eval_function(&mut self, node: &CallNode) -> Result<Value, ()> {
        let name = match node.head.args.first().map(|a| a.raw.trim()) {
            Some(n) if !n.is_empty() => n.to_string(),
            _ => {
                self.diag(node.line, ".function 缺少函数名".to_string());
                return Err(());
            }
        };
        let body = node.body.clone().unwrap_or_default();
        let (params, rest) = Evaluator::lambda_params(&body, false);
        self.define(&name, Value::Lambda { params, body: rest.to_vec() });
        Ok(Value::None)
    }

    fn eval_var(&mut self, node: &CallNode) -> Result<Value, ()> {
        let name = match node.head.args.first().map(|a| a.raw.trim()) {
            Some(n) if !n.is_empty() => n.to_string(),
            _ => {
                self.diag(node.line, ".var 缺少变量名".to_string());
                return Err(());
            }
        };
        let value = match node.head.args.get(1) {
            Some(a) => self.eval_raw(&a.raw)?,
            None => match node.body {
                // 块变量：`.var {name}` + 缩进块，值是块内容的求值结果。
                // 块体恰好是一个调用时直接取它的返回值，保住类型（.dictionary 的 Dict、
                // .json 的集合等要能整只存进变量再参与链式调用）；多块内容仍走文本拼接。
                Some(ref body) if body.len() == 1 && matches!(body[0], Block::Call(_)) => {
                    match &body[0] {
                        Block::Call(c) => self.eval_call(c)?,
                        _ => unreachable!(),
                    }
                }
                Some(ref body) => {
                    self.push_scope();
                    let r = self.eval_blocks(body);
                    self.pop_scope();
                    r?
                }
                None => Value::None,
            },
        };
        self.define(&name, value.clone());
        Ok(Value::None) // .var 是定义，不产生输出
    }

    /// foreach 的执行核心（首段与链上两种入口共用）
    fn run_foreach(&mut self, items: Vec<Value>, body: &[Block]) -> Result<Value, ()> {
        let (params, rest) = Evaluator::lambda_params(body, true);
        if params.is_empty() {
            self.diagnostics.push(Diagnostic { line: 0, message: ".foreach 缺少迭代参数".to_string() });
            return Err(());
        }
        let mut outs: Vec<String> = Vec::new();
        for item in items {
            // 解构：多参数 lambda 收到列表项时按位置拆包（字典条目是 [键, 值] 对）
            let bound: Vec<Value> = if params.len() > 1 {
                match &item {
                    Value::List(xs) if xs.len() >= params.len() => xs.clone(),
                    _ => vec![item],
                }
            } else {
                vec![item]
            };
            self.push_scope();
            for (i, p) in params.iter().enumerate() {
                let optional = p.ends_with('?');
                let name = p.trim_end_matches('?');
                match bound.get(i) {
                    Some(v) => self.define(name, v.clone()),
                    None if optional => self.define(name, Value::None),
                    None => {
                        self.diagnostics.push(Diagnostic { line: 0, message: format!("缺少参数 .{}", name) });
                        break;
                    }
                }
            }
            let r: Result<String, ()> = match self.eval_blocks(rest) {
                Ok(v) => Ok(v.to_output()),
                Err(()) => Ok(String::new()), // 单项失败不炸整个循环（诊断已记录）
            };
            self.pop_scope();
            if let Ok(o) = r {
                outs.push(o);
            }
        }
        Ok(Value::Markdown(outs.join("\n")))
    }

    /// .repeat {times} + body：重复求值 n 次，按行拼接
    fn run_repeat(&mut self, times: f64, body: &[Block]) -> Result<Value, ()> {
        let mut outs: Vec<String> = Vec::new();
        for _ in 0..times.max(0.0) as usize {
            self.push_scope();
            let r: Result<String, ()> = match self.eval_blocks(body) {
                Ok(v) => Ok(v.to_output()),
                Err(()) => Ok(String::new()),
            };
            self.pop_scope();
            if let Ok(o) = r {
                outs.push(o);
            }
        }
        Ok(Value::Markdown(outs.join("\n")))
    }

    /// .if / .ifnot：条件成立（ifnot 为不成立）时求值 body，否则输出空
    fn eval_if(&mut self, node: &CallNode, negate: bool) -> Result<Value, ()> {
        let cond = match node.head.args.first() {
            Some(a) => self.eval_raw(&a.raw)?,
            None => {
                self.diag(node.line, ".if 缺少条件".to_string());
                return Err(());
            }
        };
        let truth = match cond.as_bool() {
            Some(b) => b,
            None => {
                self.diag(node.line, ".if 条件必须是布尔（yes / no）".to_string());
                return Err(());
            }
        };
        let run = if negate { !truth } else { truth };
        if !run {
            return Ok(Value::None);
        }
        let body = node.body.clone().unwrap_or_default();
        self.push_scope();
        let r = self.eval_blocks(&body);
        self.pop_scope();
        r
    }

    fn eval_let(&mut self, node: &CallNode) -> Result<Value, ()> {
        let value = match node.head.args.first() {
            Some(a) => self.eval_raw(&a.raw)?,
            None => Value::None,
        };
        let body = node.body.clone().unwrap_or_default();
        let (params, rest) = Evaluator::lambda_params(&body, false);
        self.push_scope();
        let r = self.bind_and_run(&params, rest, &[value], node);
        self.pop_scope();
        r
    }
}

/// 字面量推断：yes|no → 布尔，N..M → 区间，数字 → Num，其余 → Str（文本先过一遍它，
/// 以便 `.:name:` 型实参求值结果再次落型——数字算式的链式结果要能继续参与数学运算）
pub fn infer_literal_like(trimmed: &str) -> Value {
    if trimmed == "yes" {
        return Value::Bool(true);
    }
    if trimmed == "no" {
        return Value::Bool(false);
    }
    if let Some((a, b)) = trimmed.split_once("..") {
        if let (Ok(a), Ok(b)) = (a.trim().parse::<i64>(), b.trim().parse::<i64>()) {
            return Value::Range(a, b);
        }
    }
    if let Ok(n) = trimmed.parse::<f64>() {
        return Value::Num(n);
    }
    Value::Str(trimmed.to_string())
}

/// 内联 lambda 实参解析（`{x: .x::isgreater {5}}` / `{.1::average::round}`）。
/// 参数头与块形态同规则（token 序列 + 冒号；token 只含字母数字下划线）：
/// 行内形态头在同行（`x: body`），块形态头独占一行（行尾冒号，body 在后续行）；
/// 无参数头 = 隐式首参 `.1`。只在 builtin 声明的 lambda 实参位调用——
/// 普通文本实参不进来，"Note: xxx" 这类形似参数头的内容不受影响。
pub fn parse_lambda_raw(raw: &str) -> Value {
    let trimmed = raw.trim();
    let mut params: Vec<String> = Vec::new();
    let mut body = trimmed;
    let first_end = trimmed.find('\n').unwrap_or(trimmed.len());
    let first = &trimmed[..first_end];
    if let Some(head) = first.strip_suffix(':') {
        // 块形态：参数头独占一行
        let tokens: Vec<&str> = head.split_whitespace().collect();
        if !tokens.is_empty() && tokens.iter().all(|w| valid_param_token(w)) {
            params = tokens.iter().map(|w| w.to_string()).collect();
            body = trimmed[first_end..].trim_start();
        }
    } else if let Some(colon) = first.find(':') {
        // 行内形态：头在冒号前，body 是冒号后的余文（含后续行）
        let tokens: Vec<&str> = first[..colon].split_whitespace().collect();
        if !tokens.is_empty() && tokens.iter().all(|w| valid_param_token(w)) {
            params = tokens.iter().map(|w| w.to_string()).collect();
            body = trimmed[colon + 1..].trim_start();
        }
    }
    if params.is_empty() {
        params.push("1".to_string());
    }
    let blocks = parse_document(body);
    Value::Lambda { params, body: blocks }
}

fn valid_param_token(w: &str) -> bool {
    !w.is_empty() && w.chars().all(|c| c.is_alphanumeric() || c == '_')
}

/// 整篇文档求值入口（无库 / 包目录的便捷形态，单测用；生产走 eval_document_with）。
/// 出口做一步引文解析：.cite 在求值期只能落占位符（编号由 .bibliography 的条目顺序定，
/// 而 cite 常出现在 bibliography 之前），统一在此替换成 [n] 形态。
#[cfg_attr(not(test), allow(dead_code))]
pub fn eval_document(
    blocks: &[Block],
    builtins: HashMap<String, Builtin>,
    doc_dir: Option<std::path::PathBuf>,
) -> (String, Vec<Diagnostic>) {
    eval_document_with(blocks, builtins, doc_dir, None, None)
}

/// 带库目录的求值入口（阶段 4）：libs_dir = 可加载库目录（Libraries/），
/// packages_dir = 包缓存目录（app data）。qd_eval 命令传入；测试与旧调用方走 eval_document。
pub fn eval_document_with(
    blocks: &[Block],
    builtins: HashMap<String, Builtin>,
    doc_dir: Option<std::path::PathBuf>,
    libs_dir: Option<std::path::PathBuf>,
    packages_dir: Option<std::path::PathBuf>,
) -> (String, Vec<Diagnostic>) {
    let mut ev = Evaluator::new(builtins, doc_dir);
    ev.libs_dir = libs_dir;
    ev.packages_dir = packages_dir;
    eval_configured(blocks, ev)
}

pub fn eval_configured(blocks: &[Block], mut ev: Evaluator) -> (String, Vec<Diagnostic>) {
    super::localization::install_std(&mut ev);
    let mut out = ev.run_document(blocks);
    super::bibliography::resolve_citations(&mut ev, &mut out);
    super::postprocess::run(&mut ev, &mut out);
    super::reference::resolve_refs(&mut ev, &mut out);
    (out, ev.diagnostics)
}

#[cfg(test)]
mod tests {
    use super::super::parser::parse_document;
    use super::*;
    use std::collections::HashMap;

    fn run(src: &str) -> (String, Vec<Diagnostic>) {
        let blocks = parse_document(src);
        eval_document(&blocks, HashMap::new(), None)
    }

    fn out(src: &str) -> String {
        run(src).0
    }

    #[test]
    fn 变量定义与访问() {
        assert_eq!(out(".var {name} {Quarkdown}\nHello, .name!"), "Hello, Quarkdown!");
    }

    #[test]
    fn 变量重绑定() {
        assert_eq!(out(".var {n} {5}\n.var {n} {6}\n.n"), "6");
    }

    #[test]
    fn 变量重绑定的调用形式() {
        assert_eq!(out(".var {n} {5}\n.n {6}\n.n"), "6");
    }

    #[test]
    fn 函数定义与调用_可选参数缺省为空() {
        assert_eq!(out(".function {greet}\n    to from?:\n    Hello, .to from .from!\n\n.greet {world}"), "Hello, world from !");
    }

    #[test]
    fn 函数返回加粗内容() {
        assert_eq!(out(".function {greet}\n    to:\n    **Hello, .to**\n\n.greet {world}"), "**Hello, world**");
    }

    #[test]
    fn 函数重定义以后者为准() {
        assert_eq!(out(".function {f}\n    A\n\n.function {f}\n    B\n\n.f"), "B");
    }

    #[test]
    fn 条件_if_ifnot() {
        assert_eq!(out(".if {yes}\n    A\n.ifnot {yes}\n    B"), "A");
        assert_eq!(out(".if {no}\n    A\n.ifnot {no}\n    B"), "B");
    }

    #[test]
    fn let_绑定条件变量() {
        assert_eq!(out(".let {3}\n    n:\n    value is .n"), "value is 3");
    }

    #[test]
    fn 错误降级_未知函数输出原文并出诊断() {
        let (text, diags) = run(".nosuch {x}");
        assert_eq!(text, ".nosuch {x}");
        assert_eq!(diags.len(), 1);
        assert_eq!(diags[0].line, 1);
        assert!(diags[0].message.contains("nosuch"));
    }

    #[test]
    fn 递归过深_诊断而非栈溢出() {
        let (text, diags) = run(".function {loop}\n    .loop\n\n.loop");
        assert_eq!(text, ".loop");
        assert!(diags.iter().any(|d| d.message.contains("递归")));
    }

    #[test]
    fn 数字与布尔输出格式() {
        assert_eq!(out(".var {n} {5}\n.n"), "5");
        assert_eq!(out(".var {b} {yes}\n.b"), "yes");
    }

    #[test]
    fn 行内调用嵌入句子() {
        assert_eq!(out(".var {name} {NoteLume}\nWelcome to .name, enjoy!"), "Welcome to NoteLume, enjoy!");
    }

    #[test]
    fn 区间字面量输出() {
        assert_eq!(out(".var {r} {2..4}\n.r"), "2\n3\n4");
    }

    #[test]
    fn foreach_显式参数() {
        assert_eq!(out(".foreach {2..4}\n    n:\n    The number is .n"), "The number is 2\nThe number is 3\nThe number is 4");
    }

    #[test]
    fn foreach_隐式首参() {
        assert_eq!(out(".foreach {1..3}\n    .1"), "1\n2\n3");
    }

    #[test]
    fn foreach_列表变量() {
        assert_eq!(out(".var {letters}\n    - A\n    - B\n\n.foreach {.letters}\n    l:\n    letter .l"), "letter A\nletter B");
    }

    #[test]
    fn repeat_重复求值() {
        assert_eq!(out(".repeat {3}\n    x"), "x\nx\nx");
    }

    #[test]
    fn foreach_嵌套条件() {
        assert_eq!(out(".foreach {1..2}\n    .if {yes}\n        item .1"), "item 1\nitem 2");
    }

    #[test]
    fn 多块文本拼接() {
        assert_eq!(out("# 标题\n\n正文一段"), "# 标题\n\n正文一段");
    }
}

import { getLocale, t } from '../i18n.js'

// Harmony-only labels follow the desktop locale order and share the editor translations.
const labels = {
  temporary: ['仅本次打开', '僅本次開啟', 'Open once', 'Ouvrir une fois', 'Einmal öffnen'],
  temporaryHint: ['系统只授予本次访问权限。保存会直接写入所选文件夹，重启应用后需要重新选择。', '系統只授予本次存取權限。儲存會直接寫入所選資料夾，重啟後需重新選擇。', 'The system granted temporary access. Edits are saved to the selected folder. Select it again after restarting.', 'Accès temporaire uniquement. Les modifications sont enregistrées dans le dossier. Sélectionnez-le à nouveau après le redémarrage.', 'Nur temporärer Zugriff. Änderungen werden im Ordner gespeichert. Nach dem Neustart erneut auswählen.'],
  scratch: ['本机草稿', '本機草稿', 'On this device', 'Sur cet appareil', 'Auf diesem Gerät'],
  newNote: ['新建笔记', '新增筆記', 'New note', 'Nouvelle note', 'Neue Notiz'],
  draft_conflict: ['另一处编辑已更新草稿，请先复制当前内容。', '另一處編輯已更新草稿，請先複製目前內容。', 'Another editor updated this draft. Copy your text first.', 'Le brouillon a changé ailleurs. Copiez votre texte.', 'Der Entwurf wurde geändert. Kopiere zuerst deinen Text.'],
  reload: ['重新载入', '重新載入', 'Reload', 'Recharger', 'Neu laden'],
  welcome: ['欢迎使用 NoteLume', '歡迎使用 NoteLume', 'Welcome to NoteLume', 'Bienvenue dans NoteLume', 'Willkommen bei NoteLume'],
  guide: ['Markdown 速查', 'Markdown 速查', 'Markdown guide', 'Guide Markdown', 'Markdown-Hilfe'],
  storage: ['草稿保存失败。请复制内容并检查剩余空间。', '草稿儲存失敗。請複製內容並檢查剩餘空間。', 'Draft not saved. Copy your text and check storage.', 'Échec de l’enregistrement. Copiez le texte et vérifiez l’espace disponible.', 'Entwurf nicht gespeichert. Text kopieren und Speicherplatz prüfen.'],
  unsupported: ['此设备或目录不支持持久读写。请选择可读写的本地文件夹。', '此裝置或目錄不支援持久讀寫。請選擇可讀寫的本機資料夾。', 'Choose a writable local folder on a device with persistent access.', 'Sélectionnez un dossier local modifiable autorisant un accès permanent.', 'Einen lokalen Ordner mit dauerhaftem Schreibzugriff wählen.'],
  permission_lost: ['文件夹授权已失效。请重新选择文件夹。', '資料夾授權已失效。請重新選擇資料夾。', 'Folder access expired. Select it again.', 'Accès perdu. Sélectionnez de nouveau le dossier.', 'Zugriff abgelaufen. Ordner erneut auswählen.'],
  not_found: ['找不到文件或备份。', '找不到檔案或備份。', 'File or backup not found.', 'Fichier ou sauvegarde introuvable.', 'Datei oder Sicherung nicht gefunden.'],
  exists: ['已存在同名文件。', '已有同名檔案。', 'That file already exists.', 'Ce fichier existe déjà.', 'Datei bereits vorhanden.'],
  conflict: ['文件已被外部修改。请另存副本或重新载入。', '檔案已在外部變更。請另存副本或重新載入。', 'File changed elsewhere. Save a copy or reload.', 'Le fichier a changé. Enregistrez une copie ou rechargez.', 'Datei extern geändert. Kopie speichern oder neu laden.'],
  escape: ['名称无效，或路径超出当前文件夹。', '名稱無效，或路徑超出目前資料夾。', 'Invalid name or path outside this folder.', 'Nom ou chemin non valide.', 'Ungültiger Name oder Pfad.'],
  encoding: ['仅支持 UTF-8 文本。', '僅支援 UTF-8 文字。', 'Only UTF-8 text is supported.', 'Seul le texte UTF-8 est pris en charge.', 'Nur UTF-8-Text wird unterstützt.'],
  too_large: ['笔记或目录过大。', '筆記或目錄過大。', 'Note or folder too large.', 'Note ou dossier trop volumineux.', 'Notiz oder Ordner zu groß.'],
  bridge: ['鸿蒙系统服务未连接。', '鴻蒙系統服務未連線。', 'HarmonyOS bridge unavailable.', 'Service HarmonyOS indisponible.', 'HarmonyOS-Dienst nicht verfügbar.'],
  stale: ['笔记库已切换。请重新打开文件。', '筆記庫已切換。請重新開啟檔案。', 'Folder changed. Reopen the note.', 'Dossier modifié. Rouvrez la note.', 'Ordner gewechselt. Notiz erneut öffnen.'],
  io: ['操作失败，请检查文件夹权限或存储空间。', '操作失敗，請檢查資料夾權限或儲存空間。', 'Check folder access and free storage.', 'Vérifiez les autorisations et l’espace disponible.', 'Ordnerzugriff und Speicherplatz prüfen.'],
  preview: ['浏览器预览只能使用本机草稿。请在鸿蒙应用里选择文件夹。', '瀏覽器預覽僅能使用本機草稿。請在鴻蒙應用程式中選擇資料夾。', 'Open the HarmonyOS app to select a folder. This preview uses local drafts.', 'Ouvrez l’application HarmonyOS pour sélectionner un dossier.', 'Ordner in der HarmonyOS-App öffnen. Die Vorschau nutzt lokale Entwürfe.']
}

export function msg(key) {
  const index = ['zh-CN', 'zh-Hant', 'en-US', 'fr-FR', 'de-DE'].indexOf(getLocale())
  return labels[key]?.[index] ?? t(key)
}

export function seedNotes() {
  const welcome = msg('welcome'), guide = msg('guide')
  const zh = getLocale().startsWith('zh')
  const intro = zh ? `# ${welcome}

这里是你的第一篇笔记。点一下正文，就可以开始写作。

## 从一个想法开始

在工具栏试试**加粗**、引用和列表，也可以切换到 Markdown 源码。写下的内容会在本机保留草稿。

> 把零散的灵感记下来，再慢慢连成一篇文章。

## 整理你的笔记

- 打开文件夹，选择已有的 Markdown 笔记库。
- 在侧栏搜索标题，快速找到要读的笔记。
- 点击 [[${guide}]]，查看常用写法。

## 在电脑上写作

用 **Ctrl + N** 新建，**Ctrl + S** 保存。宽屏下可以把另一篇笔记放在右侧，一边阅读，一边整理。
` : `# ${welcome}

Select any paragraph to start writing.

## Capture an idea

Use the toolbar for **bold text**, quotes and lists, or switch to Markdown source. Drafts stay on this device.

> A small note today can become an article tomorrow.

## Your notes

- Open a folder of Markdown files.
- Search titles in the sidebar.
- Follow [[${guide}]] for a quick reference.

## At your desk

Use **Ctrl + N** to create a note and **Ctrl + S** to save. On a wide screen, open another note alongside this one.
`
  const lines = ['# ' + guide, '', zh ? '## 常用写法' : '## Syntax', '',
    '| Markdown | ' + (zh ? '效果' : 'Result') + ' |', '| --- | --- |', '| `**Bold**` | **Bold** |',
    '| `*Italic*` | *Italic* |', '| `~~Text~~` | ~~Text~~ |', '',
    zh ? '## 组织内容' : '## Structure', '', '```md', '# ' + welcome, '', '- [ ] ' + msg('newNote'), '```', '', '[[' + welcome + ']]']
  return [[welcome + '.md', intro], [guide + '.md', lines.join('\n')]]
}

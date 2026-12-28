import { getLocale, t } from '../i18n.js'
import { MESSAGES } from '../locales/index.js'

// Only the Harmony entry loads this module. The same confirmation and
// attachment dialogs must identify the actual recovery location.
const bins = {
  'zh-CN': [/系统回收站/g, '笔记库回收站'],
  'zh-Hant': [/系統(?:資源)?回收筒/g, '筆記庫回收筒'],
  'en-US': [/system (?:recycle bin|trash)/g, 'vault trash'],
  'fr-FR': [/corbeille système/g, 'corbeille du coffre'],
  'de-DE': [/System-Papierkorb/g, 'Tresor-Papierkorb'],
}
for (const [locale, [pattern, name]] of Object.entries(bins)) {
  const dict = MESSAGES[locale]
  dict['cmd.app.clipNew'] = dict['clip.title']
  for (const key of ['msg.trashConfirm', 'att.intro', 'att.deleteConfirm', 'att.logDone', 'att.logHint']) {
    dict[key] = dict[key].replace(pattern, name)
  }
}

// Harmony-only labels follow the desktop locale order and share the editor translations.
const labels = {
  locate: ['在文件树中定位', '在檔案樹中定位', 'Show in file tree', 'Afficher dans l’arborescence', 'Im Dateibaum anzeigen'],
  relative_path: ['复制库内路径', '複製庫內路徑', 'Copy vault-relative path', 'Copier le chemin relatif au coffre', 'Relativen Pfad kopieren'],
  nearby: ['导入到此文件夹…', '匯入到此資料夾…', 'Import into this folder…', 'Importer dans ce dossier…', 'In diesen Ordner importieren…'],
  'cmd.app.qdVaultFiles': ['允许 Quarkdown 读取本库数据', '允許 Quarkdown 讀取本庫資料', 'Allow Quarkdown to read vault data', 'Autoriser Quarkdown à lire le coffre', 'Quarkdown-Zugriff auf Tresordaten'],
  qd_permission: ['仅在本次打开此库期间允许。笔记中的指令可以读取同目录及子目录下的文本、表格和参考文献，还能加载 Libraries 中的 .qd 文件。预览或导出可能包含这些内容。只为可信的笔记库开启。', '只在本次開啟期間允許。筆記指令可讀取同目錄及子目錄中的文字、表格及參考文獻，也能載入 Libraries 中的 .qd 檔。預覽或匯出可能包含這些內容。請只為可信任的筆記庫開啟。', 'For this session, notes can read text, tables and references in their folder and its subfolders, plus .qd libraries in Libraries. Previews and exports may contain that data. Enable only for trusted vaults.', 'Pour cette session, les notes peuvent lire les textes, tableaux et références de leur dossier et de ses sous-dossiers, ainsi que les fichiers .qd de Libraries. Les aperçus et exports peuvent inclure ces données. Réservé aux coffres de confiance.', 'In dieser Sitzung dürfen Notizen Texte, Tabellen und Quellen im eigenen Ordner und darunter sowie .qd-Dateien in Libraries lesen. Die Vorschau und Exporte können diese Daten enthalten. Nur für vertrauenswürdige Tresore aktivieren.'],
  qd_allowed: ['已允许本次读取。重新预览或导出即可使用。', '已允許本次讀取。請重新預覽或匯出。', 'Enabled for this session. Preview or export again.', 'Activé pour cette session. Relancez l’aperçu ou l’export.', 'Für diese Sitzung aktiviert. Vorschau oder Export erneut starten.'],
  qd_disabled: ['已关闭 Quarkdown 库内数据读取。', '已關閉 Quarkdown 庫內資料讀取。', 'Vault data access disabled.', 'Accès au coffre désactivé.', 'Zugriff auf Tresordaten deaktiviert.'],
  qd_reference: ['包名格式为 @atoms/包名 或 @atoms/包名:版本。', '請使用 @atoms/套件名 或 @atoms/套件名:版本。', 'Use @atoms/name or @atoms/name:version.', 'Utilisez @atoms/nom ou @atoms/nom:version.', 'Format @atoms/Name oder @atoms/Name:Version.'],
  qd_network: ['无法从 GitHub 获取 Quarkdown 包，请检查网络连接。', '無法從 GitHub 取得 Quarkdown 套件，請檢查網路。', 'Cannot download the Quarkdown package from GitHub. Check your connection.', 'Téléchargement depuis GitHub impossible. Vérifiez votre connexion.', 'Download von GitHub fehlgeschlagen. Verbindung prüfen.'],
  qd_missing: ['找不到该包或版本。', '找不到套件或版本。', 'Package or version not found.', 'Paquet ou version introuvable.', 'Paket oder Version nicht gefunden.'],
  qd_manifest: ['包清单或入口文件无效。', '套件清單或入口檔案無效。', 'Invalid manifest or entry file.', 'Manifeste ou fichier principal non valide.', 'Ungültiges Manifest oder ungültige Startdatei.'],
  qd_changed: ['该版本与已安装的内容不一致，保留了原包。', '此版本與已安裝的內容不符，已保留原套件。', 'The installed version differs. The original package was kept.', 'La version diffère. Le paquet initial a été conservé.', 'Abweichender Inhalt. Das installierte Paket bleibt erhalten.'],
  plugin_review: ['此插件在隔离环境中运行。它可读取打开和保存的笔记、选区及编辑变化，每次最多 128K 字符。你执行插件命令时，它可以在光标处插入文字或替换选区。仅在本次打开笔记库期间有效。', '此外掛程式在隔離環境中執行，可讀取開啟和儲存的筆記、選取內容與編輯變更，每次最多 128K 字元。執行外掛命令時可插入文字或取代選取內容。僅限本次開啟筆記庫期間。', 'Runs in isolation. It can read open and saved notes, selections and edits up to 128K characters at a time. Running a command can insert text or replace your selection. Access lasts for this session.', 'Exécution isolée. Lecture des notes ouvertes ou enregistrées, sélections et modifications, dans la limite de 128 K caractères. Une commande peut insérer du texte ou remplacer la sélection. Accès limité à cette session.', 'Isolierte Ausführung. Die Erweiterung sieht geöffnete und gespeicherte Notizen, Auswahl und Änderungen bis zu 128 K Zeichen. Befehle können Text einfügen oder die Auswahl ersetzen. Nur für diese Sitzung.'],
  plugin_enable: ['本次启用', '本次啟用', 'Enable for session', 'Activer pour cette session', 'Für diese Sitzung aktivieren'],
  plugin_limit: ['可同时启用 4 个插件。请先停用其中一个。', '可同時啟用 4 個外掛程式。請先停用一個。', 'Disable a plugin before enabling a fifth.', 'Désactivez une extension avant d’en activer une cinquième.', 'Vor dem Aktivieren einer fünften Erweiterung eine andere deaktivieren.'],
  plugin_denied: ['当前仅支持编辑器权限', '目前僅支援編輯器權限', 'Only editor permissions are available', 'Seules les fonctions d’édition sont disponibles', 'Nur Editorrechte verfügbar'],
  plugin_worker: ['设备无法启动插件隔离环境。', '裝置無法啟動外掛隔離環境。', 'Unable to start an isolated plugin on this device.', 'Impossible de démarrer une extension isolée sur cet appareil.', 'Isolierte Ausführung auf diesem Gerät nicht verfügbar.'],
  plugin_timeout: ['插件运行超时，已停用。', '外掛程式執行逾時，已停用。', 'Plugin timed out and was stopped.', 'Délai dépassé. Extension arrêtée.', 'Zeitlimit überschritten. Erweiterung gestoppt.'],
  plugin_failed: ['插件运行失败，请检查入口文件及所用接口。', '外掛程式執行失敗，請檢查進入點與使用的介面。', 'Plugin failed. Check the entry file and APIs used.', 'Échec de l’extension. Vérifiez le fichier principal et les interfaces.', 'Erweiterungsfehler. Einstieg und Schnittstellen prüfen.'],
  plugin_editor: ['请先进入可编辑的笔记正文。', '請先進入可編輯的筆記內文。', 'Open an editable note first.', 'Ouvrez une note modifiable.', 'Zuerst eine bearbeitbare Notiz öffnen.'],
  plugin_changed: ['笔记或选区已变化，插件没有插入文字。', '筆記或選取內容已變更，外掛程式沒有插入文字。', 'Note or selection changed. No insertion made.', 'Note ou sélection modifiée. Aucune insertion.', 'Notiz oder Auswahl geändert. Kein Text eingefügt.'],
  plugin_key: ['键位已占用', '按鍵已被使用', 'Key in use', 'Touche utilisée', 'Taste belegt'],
  clip_review: ['仅本次打开笔记库时接收本机扩展发来的内容。点顶部提示预览并保存。关闭服务、切换笔记库或退出会清空待确认内容。', '僅本次開啟筆記庫時接收本機擴充功能送來的內容。點上方提示預覽並儲存。關閉服務、切換筆記庫或離開時會清空待確認內容。', 'Receive clips from a local extension for this session. Use the top banner to review and save. Stopping, switching vaults or quitting clears pending clips.', 'Réception locale pour cette session. Utilisez le bandeau pour vérifier et enregistrer. Les captures en attente disparaissent à l’arrêt, au changement de coffre ou à la fermeture.', 'Lokale Clips für diese Sitzung empfangen. Oben prüfen und speichern. Beim Stoppen, Wechseln des Tresors oder Beenden werden offene Clips verworfen.'],
  clip_embedded: ['保存扩展随正文提供的图片，单张上限 5 MB。未附带的图片保留原链接。', '儲存擴充功能隨內文提供的圖片，每張上限 5 MB。未附加的圖片保留原連結。', 'Save images supplied by the extension, up to 5 MB each. Other images keep their links.', 'Enregistrer les images jointes de 5 Mo maximum. Les autres restent des liens.', 'Mitgesendete Bilder bis je 5 MB speichern. Andere Bilder bleiben verlinkt.'],
  clip_pending: ['有待确认的剪藏', '有待確認的剪藏', 'Clips awaiting review', 'Captures à vérifier', 'Clips zur Prüfung'],
  clip_stop: ['关闭接收会清空待确认的剪藏，确定关闭吗？', '關閉接收會清空待確認的剪藏，確定關閉嗎？', 'Stop receiving and discard all pending clips?', 'Arrêter et supprimer les captures en attente ?', 'Empfang beenden und offene Clips verwerfen?'],
  clip_port: ['无法启用该端口。请选择 1024 到 65535 之间的空闲端口。', '無法啟用該連接埠。請選擇 1024 到 65535 之間的可用連接埠。', 'Choose an available port from 1024 to 65535.', 'Choisissez un port libre entre 1024 et 65535.', 'Freien Port zwischen 1024 und 65535 wählen.'],
  clip_image: ['请选择有效图片，每张不超过 5 MB。', '請選擇有效圖片，每張不超過 5 MB。', 'Choose a valid image up to 5 MB.', 'Choisissez une image valide de 5 Mo maximum.', 'Gültiges Bild mit höchstens 5 MB wählen.'],
  clip_url: ['请输入完整的 HTTP 或 HTTPS 链接，去掉账号和密码。', '請輸入完整的 HTTP 或 HTTPS 連結，移除帳號與密碼。', 'Use an HTTP or HTTPS link without credentials.', 'Utilisez un lien HTTP ou HTTPS sans identifiants.', 'HTTP- oder HTTPS-Link ohne Anmeldedaten eingeben.'],
  clip_title: ['请填写标题或来源链接。', '請填寫標題或來源連結。', 'Enter a title or source link.', 'Saisissez un titre ou un lien source.', 'Titel oder Quelllink eingeben.'],
  clip_empty: ['请粘贴文字、填写链接或添加截图。', '請貼上文字、填寫連結或加入螢幕截圖。', 'Paste text, enter a link or add a screenshot.', 'Collez du texte, indiquez un lien ou ajoutez une capture.', 'Text einfügen, Link eingeben oder Screenshot hinzufügen.'],
  clip_shot: ['添加截图', '加入截圖', 'Add screenshot', 'Ajouter une capture', 'Screenshot hinzufügen'],
  clip_page: ['整篇文章', '整篇文章', 'Article', 'Article', 'Artikel'],
  clip_selection: ['摘录', '摘錄', 'Excerpt', 'Extrait', 'Auszug'],
  clip_type: ['类型', '類型', 'Type', 'Type', 'Typ'],
  clip_body: ['粘贴正文或 Markdown。只填链接也可以保存。', '貼上內文或 Markdown。只填連結也可儲存。', 'Paste text or Markdown, or save just a link.', 'Collez du texte ou du Markdown, ou seulement un lien.', 'Text oder Markdown einfügen oder nur den Link speichern.'],
  clip_missing: ['部分图片保留原链接', '部分圖片保留原連結', 'Some images remain linked', 'Certaines images restent des liens', 'Einige Bilder bleiben verlinkt'],
  clip_renamed: ['已存在同名笔记，保存时会自动编号。', '已有同名筆記，儲存時會自動編號。', 'This name is taken. A number will be added when saving.', 'Ce nom existe déjà. Un numéro sera ajouté à l’enregistrement.', 'Der Name ist vergeben. Beim Speichern wird eine Nummer angehängt.'],
  clip_unavailable: ['所选模板不可用，请重新选择。', '所選範本無法使用，請重新選擇。', 'Choose an available template.', 'Choisissez un modèle disponible.', 'Verfügbare Vorlage auswählen.'],
  clip_saved_settings: ['剪藏设置已保存。', '剪藏設定已儲存。', 'Clipping settings saved.', 'Réglages enregistrés.', 'Clip-Einstellungen gespeichert.'],
  reconnect: ['授权已失效，点此重新选择原文件夹', '授權已失效，點此重新選擇原資料夾', 'Access expired. Select the original folder again', 'Accès expiré. Sélectionnez le dossier d’origine', 'Zugriff abgelaufen. Ursprünglichen Ordner erneut wählen'],
  wrong_vault: ['请选择原来的笔记库。当前编辑和草稿已保留。', '請選擇原來的筆記庫。目前編輯和草稿已保留。', 'Select the original vault. Your edits and drafts are still here.', 'Sélectionnez le coffre d’origine. Vos modifications et brouillons sont conservés.', 'Den ursprünglichen Tresor wählen. Änderungen und Entwürfe bleiben erhalten.'],
  skill_pick: ['选择 Markdown 技能文件', '選擇 Markdown 技能檔案', 'Choose a Markdown skill file', 'Choisir une compétence Markdown', 'Markdown-Skill auswählen'],
  skill_once: ['仅附到下一条消息', '僅附加到下一則訊息', 'Attach to next message', 'Joindre au prochain message', 'An nächste Nachricht anhängen'],
  skill_notice: ['发送下一条消息时，以下内容会作为指令发给所选 AI 服务。请只使用信任的技能。', '傳送下一則訊息時，以下內容會作為指令傳給所選 AI 服務。請只使用信任的技能。', 'With your next message, the selected AI service will receive these instructions. Only attach skills you trust.', 'Le service IA sélectionné recevra ces consignes avec le prochain message. Utilisez uniquement des compétences fiables.', 'Der gewählte KI-Dienst erhält diese Anweisungen mit der nächsten Nachricht. Nur vertrauenswürdige Skills verwenden.'],
  skill_shortened: ['仅使用正文的前 8000 个字符。', '僅使用正文的前 8000 個字元。', 'Only the first 8,000 characters are included.', 'Seuls les 8 000 premiers caractères sont inclus.', 'Nur die ersten 8.000 Zeichen werden verwendet.'],
  skill_invalid: ['请选择有正文的 Markdown 文件，大小不超过 512 KB。', '請選擇含有正文且不超過 512 KB 的 Markdown 檔案。', 'Choose a non-empty Markdown file up to 512 KB.', 'Choisissez un fichier Markdown non vide de 512 Ko maximum.', 'Eine nicht leere Markdown-Datei bis 512 KB auswählen.'],
  partial_preview: ['仅显示部分内容，保存副本会保留完整文件。', '僅顯示部分內容，儲存副本會保留完整檔案。', 'Partial preview. The copy will include the entire file.', 'Aperçu partiel. Le fichier sera copié en entier.', 'Teilvorschau. Die Kopie enthält die gesamte Datei.'],
  file_preview: ['只读预览', '唯讀預覽', 'Read-only preview', 'Aperçu en lecture seule', 'Schreibgeschützte Vorschau'],
  file_copy: ['保存副本并打开', '儲存副本並開啟', 'Save and open a copy', 'Enregistrer et ouvrir une copie', 'Kopie speichern und öffnen'],
  busy: ['正在处理上一份文档，请稍后重试。', '正在處理上一份文件，請稍後重試。', 'Another document is open for review.', 'Un autre document est en cours de révision.', 'Ein anderes Dokument ist zur Prüfung geöffnet.'],
  pdf_saved: ['已保存 PDF 文件。', '已儲存 PDF 檔案。', 'PDF saved.', 'PDF enregistré.', 'PDF gespeichert.'],
  pdf_render: ['未能生成 PDF。请检查排版后重试。', '無法產生 PDF。請檢查排版後重試。', 'Could not render the PDF. Check the layout and retry.', 'Impossible de générer le PDF. Vérifiez la mise en page.', 'PDF konnte nicht erstellt werden. Layout prüfen und erneut versuchen.'],
  daily_private: ['本机速记', '本機速記', 'On device', 'Sur l’appareil', 'Auf dem Gerät'],
  daily_here: ['当前笔记库', '目前的筆記庫', 'Current vault', 'Coffre actuel', 'Aktueller Tresor'],
  daily_choose: ['本机速记保存在本机笔记库的 Daily 文件夹，切换笔记库后仍可使用。也可以保存在当前笔记库的根目录，切换后会重新询问。', '本機速記儲存在本機筆記庫的 Daily 資料夾，切換筆記庫後仍可使用。也可以儲存在目前的筆記庫，切換後會重新詢問。', 'On-device notes live in the local Daily folder across vaults. You can also use the current vault root and choose again after switching.', 'Les notes locales restent dans le dossier Daily entre les coffres. Vous pouvez aussi choisir la racine du coffre actif et décider à nouveau au prochain changement.', 'Lokale Notizen bleiben im Ordner Daily für alle Tresore verfügbar. Beim Speichern im aktuellen Tresor wird nach einem Wechsel erneut gefragt.'],
  ai_url: ['请用 HTTPS 服务地址，仅本机回环可使用 HTTP。地址中不能含账号、参数或片段。', '請用 HTTPS 服務網址，僅本機回環可使用 HTTP。網址不得含帳號、參數或片段。', 'Use HTTPS, or HTTP on loopback only. Remove credentials, query and fragment.', 'Utilisez HTTPS ou HTTP sur la boucle locale. Retirez les identifiants, paramètres et fragments.', 'HTTPS oder HTTP auf Loopback verwenden. Anmeldung, Abfrage und Fragment entfernen.'],
  ai_key: ['无法安全保存或读取密钥。请解锁设备，重新输入完整密钥。', '無法安全儲存或讀取金鑰。請解鎖裝置，重新輸入完整金鑰。', 'Unable to store or read the key securely. Unlock your device and enter the full key.', 'Clé indisponible. Déverrouillez l’appareil et ressaisissez la clé.', 'Schlüssel nicht verfügbar. Gerät entsperren und Schlüssel erneut eingeben.'],
  ai_network: ['连接失败，请检查服务地址、网络和证书。', '連線失敗，請檢查服務網址、網路與憑證。', 'Connection failed. Check the URL, network and certificate.', 'Échec de connexion. Vérifiez l’adresse, le réseau et le certificat.', 'Verbindung fehlgeschlagen. Adresse, Netzwerk und Zertifikat prüfen.'],
  ai_redirect: ['服务返回了重定向，请填写最终服务地址。', '服務傳回重新導向，請填寫最終網址。', 'Redirect refused. Enter the final endpoint.', 'Redirection refusée. Saisissez l’adresse finale.', 'Weiterleitung abgelehnt. Zieladresse angeben.'],
  ai_provider: ['服务返回错误，请检查模型与密钥。', '服務傳回錯誤，請檢查模型與金鑰。', 'Service error. Check model and key.', 'Erreur du service. Vérifiez le modèle et la clé.', 'Dienstfehler. Modell und Schlüssel prüfen.'],
  ai_format: ['无法解析模型回复，请确认服务兼容当前接口。', '無法解析模型回覆，請確認服務與介面相容。', 'Unrecognized model response.', 'Réponse du modèle illisible.', 'Unbekannte Modellantwort.'],
  ai_truncated: ['回复未完成，已保留收到的内容。', '回覆未完成，已保留收到的內容。', 'Response interrupted. Received text was kept.', 'Réponse interrompue. Texte reçu conservé.', 'Antwort abgebrochen. Empfangener Text bleibt erhalten.'],
  ai_busy: ['请求过多，请稍后重试。', '請求過多，請稍後重試。', 'Too many requests. Try again later.', 'Trop de requêtes. Réessayez plus tard.', 'Zu viele Anfragen. Später erneut versuchen.'],
  cancelled: ['请求已停止。', '請求已停止。', 'Request stopped.', 'Requête arrêtée.', 'Anfrage beendet.'],
  ai_consent: ['请先在 AI 设置中确认服务地址和发送范围，点击保存。', '請先在 AI 設定確認服務網址與傳送範圍，點擊儲存。', 'Confirm the endpoint and context in AI settings, then save.', 'Confirmez le service et le contexte dans les réglages IA, puis enregistrez.', 'Dienst und Kontext in den KI-Einstellungen bestätigen und speichern.'],
  ai_secure: ['密钥按服务主机和端口存入系统安全存储，可留空。仅点刷新时获取模型列表。', '金鑰依主機與連接埠存入系統安全儲存，可留空。點擊重新整理才取得模型清單。', 'Optional keys are kept in secure system storage per host and port. Refresh to fetch models.', 'Clé facultative conservée dans le coffre système par hôte et port. Actualisez pour charger les modèles.', 'Optionale Schlüssel liegen je Host und Port im Systemspeicher. Aktualisieren lädt Modelle.'],
  archive_saved: ['还有未保存的修改。继续导出上次保存的版本吗？', '還有未儲存的修改。繼續匯出上次儲存的版本嗎？', 'There are unsaved edits. Export the last saved versions?', 'Des modifications ne sont pas enregistrées. Exporter les dernières versions enregistrées ?', 'Änderungen sind ungespeichert. Zuletzt gespeicherte Versionen exportieren?'],
  archive_empty: ['当前笔记库没有可导出的 Markdown 文档。', '目前筆記庫沒有可匯出的 Markdown 文件。', 'This vault has no Markdown notes to export.', 'Ce coffre ne contient aucune note Markdown à exporter.', 'Dieser Tresor enthält keine Markdown-Notizen für den Export.'],
  archive_done: ['已将 {n} 篇笔记和引用的图片保存到 ZIP 文件。', '已將 {n} 篇筆記與引用的圖片儲存到 ZIP 檔案。', 'Saved {n} notes and referenced images to the ZIP file.', 'Les {n} notes et leurs images ont été enregistrées dans le fichier ZIP.', '{n} Notizen und referenzierte Bilder wurden als ZIP gespeichert.'],
  archive_incomplete: ['部分笔记无法导出，未生成 ZIP 文件。', '部分筆記無法匯出，未建立 ZIP 檔案。', 'Some notes could not be exported. No ZIP was saved.', 'Export incomplet. Le fichier ZIP n’a pas été enregistré.', 'Export unvollständig. Die ZIP-Datei wurde nicht gespeichert.'],
  ai_input: ['输入问题…', '輸入問題…', 'Ask a question…', 'Posez une question…', 'Frage stellen…'],
  ai_off: ['未开启笔记上下文。可在 AI 设置里选择要发送的内容。', '尚未開啟筆記內容。可在 AI 設定選擇傳送範圍。', 'Note context is off. Choose what to share in AI settings.', 'Les notes sont exclues. Choisissez le contexte dans les réglages IA.', 'Notizkontext ist aus. Wählen Sie die Freigabe in den KI-Einstellungen.'],
  ai_doc_on: ['提问会附上当前文档的内容。', '提問會附上目前文件的內容。', 'Questions include the current document.', 'Le document actif accompagne vos questions.', 'Fragen enthalten das aktuelle Dokument.'],
  ai_vault_on: ['提问时可发送当前文档和本库相关笔记。', '提問時可傳送目前文件與本庫相關筆記。', 'The current document and relevant notes in this vault may be sent.', 'Le document actif et les notes pertinentes de ce coffre peuvent être envoyés.', 'Aktuelles Dokument und passende Notizen dieses Tresors können gesendet werden.'],
  ai_clear: ['清空密钥', '清空金鑰', 'Clear key', 'Effacer la clé', 'Schlüssel löschen'],
  ai_tools: ['Agent 仅在允许文档上下文后才能使用工具。开启全库检索后，工具可向服务发送其他笔记的内容。', 'Agent 需獲准使用文件內容才可呼叫工具。開啟全庫搜尋後，工具可傳送其他筆記內容。', 'Agent tools require document context. Vault access allows tools to send other notes to the service.', 'Les outils exigent le contexte du document. L’accès au coffre peut transmettre d’autres notes au service.', 'Agent-Werkzeuge benötigen Dokumentkontext. Tresorzugriff erlaubt den Versand weiterer Notizen.'],
  ai_doc: ['允许发送当前文档上下文', '允許傳送目前文件內容', 'Include current document context', 'Inclure le document actif', 'Aktuelles Dokument einbeziehen'],
  ai_vault: ['允许检索并读取库内其他笔记', '允許搜尋與讀取筆記庫中的其他筆記', 'Allow search and reading of other notes', 'Autoriser la recherche et la lecture des autres notes', 'Weitere Notizen durchsuchen und lesen lassen'],
  ai_scope: ['默认只向上方服务发送你提交的问题、选区、附图和对话历史。勾选的权限仅用于当前笔记库。切换服务、密钥或发送范围会切换对话。', '預設只傳送你提交的問題、選取文字、附圖與對話紀錄。權限僅限目前筆記庫。變更服務、金鑰或範圍會切換對話。', 'By default the service gets submitted prompts, selections, images and chat history. Permissions apply to this vault. Changing service, key or context switches chats.', 'Par défaut, le service reçoit vos questions, sélections, images et messages. Autorisations limitées à ce coffre. Chaque service, clé et contexte a sa conversation.', 'Standardmäßig erhält der Dienst Fragen, Auswahl, Bilder und Verlauf. Rechte gelten für diesen Tresor. Dienst, Schlüssel und Kontext bestimmen den Chat.'],
  bin: ['笔记库回收站', '筆記庫回收筒', 'Vault trash', 'Corbeille du coffre', 'Tresor-Papierkorb'],
  restore: ['恢复', '復原', 'Restore', 'Restaurer', 'Wiederherstellen'],
  binEmpty: ['回收站是空的', '回收筒是空的', 'Trash is empty', 'La corbeille est vide', 'Papierkorb ist leer'],
  binHint: ['恢复到原位置，保留已有的同名文件。', '復原至原位置，保留已有的同名檔案。', 'Restore to the original location. Existing files are kept.', 'Restauration à l’emplacement initial sans écraser de fichier.', 'Am ursprünglichen Ort wiederherstellen. Vorhandene Dateien bleiben erhalten.'],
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

for (const [i, locale] of ['zh-CN', 'zh-Hant', 'en-US', 'fr-FR', 'de-DE'].entries()) {
  MESSAGES[locale]['cmd.app.qdVaultFiles'] = labels['cmd.app.qdVaultFiles'][i]
  MESSAGES[locale]['cmd.app.revealFile'] = MESSAGES[locale]['menu.revealInFolder'] = labels.locate[i]
  MESSAGES[locale]['menu.copyPath'] = labels.relative_path[i]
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

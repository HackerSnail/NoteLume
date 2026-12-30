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
  switchPane: ['切换窗格', '切換窗格', 'Switch pane', 'Changer de volet', 'Bereich wechseln'],
  retry_index: ['重新建立索引', '重新建立索引', 'Rebuild index', 'Reconstruire l’index', 'Index neu erstellen'],
  large_note_switch: [
    '这篇笔记较长。切换后会分段显示正文，首次加载需要一些时间。是否继续？',
    '這篇筆記較長。切換後會分段顯示內文，首次載入需要一些時間。是否繼續？',
    'This long note will be displayed in sections. The first load may take a while. Continue?',
    'Cette longue note sera affichée par sections. Le premier chargement peut prendre du temps. Continuer ?',
    'Diese lange Notiz wird abschnittsweise angezeigt. Das erste Laden kann etwas dauern. Fortfahren?',
  ],
  large_note_source: [
    '这篇长笔记含有暂不支持分段显示的格式。你可以继续编辑和保存源码。',
    '這篇長筆記含有暫不支援分段顯示的格式。你可以繼續編輯和儲存原始碼。',
    'Some formatting in this long note cannot be displayed in sections. You can still edit and save the source.',
    'Certains formats de cette longue note ne permettent pas un affichage par sections. Vous pouvez toujours modifier et enregistrer le texte source.',
    'Einige Formate dieser langen Notiz unterstützen keine abschnittsweise Ansicht. Sie können den Quelltext weiter bearbeiten und speichern.',
  ],
  large_note_failed: [
    '未能加载富文本。源码和未保存的编辑已保留，可以稍后重试。',
    '無法載入富文字。原始碼和未儲存的編輯已保留，可以稍後再試。',
    'Could not load rich text. The source and your unsaved edits are intact. Try again later.',
    'Impossible de charger le texte enrichi. Le texte source et vos modifications sont conservés. Réessayez plus tard.',
    'Die formatierte Ansicht konnte nicht geladen werden. Quelltext und Änderungen bleiben erhalten. Versuchen Sie es später erneut.',
  ],
  replace_too_large: ['替换后笔记会超过 8 MiB，正文未改动。请缩短替换文字或逐处替换。', '替換後筆記會超過 8 MiB，正文未改動。請縮短替換文字或逐處替換。', 'The result would exceed 8 MiB. The note is unchanged. Shorten the text or replace one match at a time.', 'Le résultat dépasserait 8 Mio. La note reste inchangée. Raccourcissez le texte ou remplacez les occurrences une par une.', 'Das Ergebnis wäre größer als 8 MiB. Die Notiz bleibt unverändert. Kürzen Sie den Text oder ersetzen Sie einzelne Treffer.'],
  save_busy: ['另一窗口正在保存，请稍后重试。', '另一個視窗正在儲存，請稍後重試。', 'Another window is saving. Try again shortly.', 'Enregistrement dans une autre fenêtre. Réessayez plus tard.', 'Ein anderes Fenster speichert gerade. Bitte später erneut versuchen.'],
  backup: ['无法写入历史备份，原文件未更改。', '無法寫入歷史備份，原檔案未變更。', 'Could not save a backup. The original file is unchanged.', 'Sauvegarde impossible. Le fichier original est intact.', 'Sicherung fehlgeschlagen. Die Originaldatei ist unverändert.'],
  uncertain: ['无法确认写入结果，请核对文件。', '無法確認寫入結果，請核對檔案。', 'Save could not be verified. Check the file.', 'Enregistrement non confirmé. Vérifiez le fichier.', 'Speichern konnte nicht bestätigt werden. Datei überprüfen.'],
  operation: ['保存操作缺少有效版本。', '儲存操作缺少有效版本。', 'A valid file version is required to save.', 'Version de fichier valide requise pour enregistrer.', 'Zum Speichern ist eine gültige Dateiversion erforderlich.'],
  unavailable: ['此功能在当前设备上不可用。', '此功能在目前的裝置上無法使用。', 'This feature is unavailable on this device.', 'Fonction indisponible sur cet appareil.', 'Diese Funktion ist auf diesem Gerät nicht verfügbar.'],
  clipboard_error: ['无法使用剪贴板，请重试。', '無法使用剪貼簿，請重試。', 'Cannot access the clipboard. Try again.', 'Presse-papiers inaccessible. Réessayez.', 'Kein Zugriff auf die Zwischenablage. Erneut versuchen.'],
  clipboard_large: ['文本过长，请分段复制和粘贴。', '文字過長，請分段複製及貼上。', 'Text too long. Copy and paste in smaller sections.', 'Texte trop long. Copiez et collez par sections.', 'Text zu lang. Bitte in kleineren Abschnitten kopieren und einfügen.'],
  store_update: ['发现新版本，是否打开应用市场更新？', '已有新版本，要開啟應用程式商店更新嗎？', 'An update is available. Open AppGallery?', 'Une mise à jour est disponible. Ouvrir AppGallery ?', 'Ein Update ist verfügbar. AppGallery öffnen?'],
  store_unavailable: ['当前设备没有应用市场更新服务，请通过原安装渠道获取新版本。', '目前的裝置沒有應用程式商店更新服務，請透過原安裝管道取得新版本。', 'AppGallery updates are unavailable. Check the original installation source.', 'AppGallery est indisponible. Utilisez la source d’installation initiale pour les mises à jour.', 'AppGallery ist nicht verfügbar. Updates über die ursprüngliche Installationsquelle beziehen.'],
  ai_local_hint: ['连接本机运行的 Ollama 服务（127.0.0.1:11434）。点“重新探测”查看已安装的模型。', '連接本機執行的 Ollama 服務（127.0.0.1:11434）。點「重新探測」查看已安裝的模型。', 'Connect to Ollama on this device at 127.0.0.1:11434. Retry to list installed models.', 'Ollama doit être actif sur cet appareil (127.0.0.1:11434). Relancez la détection pour afficher les modèles.', 'Ollama muss auf diesem Gerät unter 127.0.0.1:11434 laufen. Erneut prüfen, um die Modelle anzuzeigen.'],
  ai_local_download: ['将请本机 Ollama 联网下载模型，占用流量和存储空间。不会发送笔记或密钥。请保持应用在前台。', '將請本機 Ollama 連網下載模型，使用流量和儲存空間。不會傳送筆記或金鑰。請讓應用程式保持在前景。', 'Ollama on this device will download the model using network data and storage. No notes or keys are sent. Keep the app in the foreground.', 'Ollama téléchargera le modèle sur cet appareil et utilisera des données et du stockage. Aucune note ni clé ne sera envoyée. Gardez l’application au premier plan.', 'Ollama lädt das Modell auf diesem Gerät herunter. Dies verbraucht Datenvolumen und Speicher. Notizen und Schlüssel werden nicht gesendet. Die App im Vordergrund lassen.'],
  'att.preview': ['预览图片', '預覽圖片', 'Preview image', 'Aperçu de l’image', 'Bildvorschau'],
  image_load: ['加载外链图片', '載入外部圖片', 'Load linked image', 'Charger l’image distante', 'Externes Bild laden'],
  image_confirm: ['将直接请求下方图片链接。网站会看到你的 IP 地址。不会发送笔记正文或登录信息。', '將直接請求下方圖片連結。網站會看到你的 IP 位址。不會傳送筆記內文或登入資訊。', 'Request the image below? The site will see your IP address. Note text and login details stay private.', 'Le site verra votre adresse IP. Le texte de la note et vos identifiants ne seront pas envoyés.', 'Die Website sieht deine IP-Adresse. Notiztext und Anmeldedaten werden nicht gesendet.'],
  image_url: ['仅支持不含账号密码的 HTTPS 域名链接。', '僅支援不含帳號密碼的 HTTPS 網域連結。', 'Use an HTTPS domain URL without credentials.', 'Utilisez une adresse HTTPS avec un nom de domaine et sans identifiants.', 'Eine HTTPS-Domain ohne Zugangsdaten verwenden.'],
  image_format: ['无法读取图片，请检查图片格式和内容。', '無法讀取圖片，請檢查圖片格式與內容。', 'Cannot read this image. Check its format and contents.', 'Vérifiez le format et le contenu de l’image.', 'Bild kann nicht gelesen werden. Format und Inhalt prüfen.'],
  image_large: ['图片过大。外链图片上限为 8 MB，复制和外链预览最多支持 1,677 万像素。', '圖片過大。外部圖片上限為 8 MB，複製及外部預覽最多支援 1,677 萬像素。', 'Image too large. Linked images are limited to 8 MB. Copy and remote preview support up to 16.77 MP.', 'Image trop grande. Limites de 8 Mo à distance et de 16,77 Mpx pour la copie et l’aperçu distant.', 'Bild zu groß. Externe Bilder bis 8 MB, Kopieren und externe Vorschau bis 16,77 MP.'],
  image_network: ['下载失败，请检查网络，或使用不需要登录和跳转的图片直链。', '下載失敗，請檢查網路，或使用不需登入或重新導向的圖片直連。', 'Download failed. Check your connection or use a direct link without sign-in or redirects.', 'Échec du téléchargement. Vérifiez le réseau ou utilisez un lien direct sans connexion ni redirection.', 'Download fehlgeschlagen. Netzwerk prüfen oder direkten Link ohne Anmeldung und Weiterleitung verwenden.'],
  image_copy: ['无法复制图像，请尝试另存为。', '無法複製圖像，請嘗試另存新檔。', 'Cannot copy image. Try Save as.', 'Impossible de copier l’image. Essayez Enregistrer sous.', 'Bild konnte nicht kopiert werden. Versuche „Speichern unter“.'],
  image_busy: ['已有图片正在下载，请稍后再试。', '已有圖片正在下載，請稍後再試。', 'Another image is downloading. Try again shortly.', 'Une image se télécharge déjà. Réessayez plus tard.', 'Ein Bild wird bereits geladen. Bitte später erneut versuchen.'],
  image_changed: ['笔记或附件目录已变化，请重新选择图片。', '筆記或附件目錄已變更，請重新選擇圖片。', 'The note or attachment folder changed. Select the images again.', 'La note ou le dossier des pièces jointes a changé. Sélectionnez à nouveau les images.', 'Notiz oder Anhangsordner geändert. Bilder erneut auswählen.'],
  image_batch: ['一次最多选择 8 张图片，总大小不超过 24 MB。', '一次最多選擇 8 張圖片，總大小不超過 24 MB。', 'Choose up to 8 images, 24 MB in total.', 'Choisissez jusqu’à 8 images, 24 Mo au total.', 'Bis zu 8 Bilder und insgesamt 24 MB auswählen.'],
  git_review_fetch: ['下载远端分支记录，保留当前文件。', '下載遠端分支記錄，保留目前檔案。', 'Download remote branches and keep the current files.', 'Télécharger les branches distantes en conservant les fichiers actuels.', 'Remote-Branches laden und lokale Dateien beibehalten.'],
  git_review_pull: ['仅在可以快进时更新本地文件。', '僅在可以快轉時更新本機檔案。', 'Update local files only if a fast-forward is possible.', 'Mettre à jour les fichiers locaux en avance rapide uniquement.', 'Lokale Dateien nur per Fast-Forward aktualisieren.'],
  git_review_push: ['将此分支已提交的文件和历史发送到上方地址。请核对接收方。', '將此分支已提交的檔案和歷史傳送到上方位址。請核對接收方。', 'Send committed files and history on this branch to the address above. Verify the destination.', 'Vérifiez la destination avant d’y envoyer les fichiers validés et leur historique.', 'Ziel prüfen. Die Commits dieses Branches samt Dateiverlauf werden dorthin übertragen.'],
  git_review_merge: ['更新本地文件。分支已分叉时会创建合并提交，遇到冲突可逐个选择版本。', '更新本機檔案。分支分歧時建立合併提交，衝突可逐一選擇版本。', 'Update local files. Divergent histories create a merge commit. You can review each conflict.', 'Mettre à jour les fichiers locaux. Les branches divergentes seront fusionnées après examen des conflits.', 'Lokale Dateien aktualisieren. Bei abweichenden Verläufen entsteht nach der Konfliktprüfung ein Merge-Commit.'],
  git_review_conflicts: ['为每个文件选择版本。预览最多显示前 2048 个字符，Markdown 笔记可对照全文编辑。取消会保留本地文件。', '為每個檔案選取版本。最多預覽前 2048 個字元，Markdown 筆記可對照全文編輯。取消會保留本機檔案。', 'Choose a version for each file. Previews show up to 2,048 characters. Compare and edit Markdown notes in full. Cancel keeps local files.', 'Choisissez une version par fichier. Les aperçus affichent 2 048 caractères. Les notes Markdown sont modifiables en entier. Annuler conserve les fichiers locaux.', 'Je Datei eine Version wählen. Vorschau bis 2048 Zeichen. Markdown-Notizen vollständig vergleichen und bearbeiten. Abbrechen behält lokale Dateien bei.'],
  git_edit: ['对照全文编辑', '對照全文編輯', 'Compare and edit', 'Comparer et modifier', 'Vergleichen und bearbeiten'],
  git_reedit: ['继续编辑合并结果', '繼續編輯合併結果', 'Edit result again', 'Revoir le résultat', 'Ergebnis weiterbearbeiten'],
  git_ours: ['本地原文', '本機原文', 'Local version', 'Version locale', 'Lokale Version'],
  git_theirs: ['远端原文', '遠端原文', 'Remote version', 'Version distante', 'Remote-Version'],
  git_result: ['合并结果', '合併結果', 'Merge result', 'Résultat de la fusion', 'Zusammengeführter Text'],
  git_apply_text: ['采用编辑结果', '採用編輯結果', 'Use edited text', 'Utiliser ce texte', 'Text übernehmen'],
  git_edit_hint: ['切换原文只改变对照区。提交合并后，笔记才会更新。', '切換原文只變更對照區。提交合併後才會更新筆記。', 'Switching versions only changes the reference. The note updates when you commit the merge.', 'Changer de version modifie uniquement la référence. La note sera mise à jour à la validation de la fusion.', 'Ein Versionswechsel ändert nur die Vergleichsansicht. Die Notiz wird erst beim Merge-Commit aktualisiert.'],
  git_text_required: ['请填写合并后的笔记正文。', '請填寫合併後的筆記內文。', 'Enter the merged note text.', 'Saisissez le contenu de la note fusionnée.', 'Bitte den zusammengeführten Text eingeben.'],
  git_text_limit: ['本次合并中手动编辑的笔记合计不能超过 8 MB。', '本次合併中手動編輯的筆記合計不能超過 8 MB。', 'Edited notes in this merge are limited to 8 MB in total.', 'Les notes modifiées lors de cette fusion sont limitées à 8 Mo au total.', 'Manuell bearbeitete Notizen dürfen bei diesem Merge insgesamt höchstens 8 MB umfassen.'],
  git_track: ['成功后跟踪', '成功後追蹤', 'Track on success', 'Suivi après réussite', 'Anschließend folgen'],
  git_credentials: ['私有仓库登录', '私人倉庫登入', 'Private repository sign-in', 'Connexion au dépôt privé', 'Anmeldung für privates Repository'],
  git_username: ['用户名', '使用者名稱', 'Username', 'Identifiant', 'Benutzername'],
  git_token: ['访问令牌', '存取權杖', 'Access token', 'Jeton d’accès', 'Zugriffstoken'],
  git_once: ['仅支持 HTTPS，用户名和令牌仅用于本次同步。', '僅支援 HTTPS，帳號與權杖僅用於此次同步。', 'HTTPS only. Username and token are used only for this operation.', 'HTTPS uniquement. Identifiant et jeton réservés à cette opération.', 'Nur HTTPS. Benutzername und Token gelten nur für diesen Vorgang.'],
  git_loopback: ['本机 HTTP 测试服务，仅匿名连接。', '本機 HTTP 測試服務，僅匿名連線。', 'Local HTTP test service. Anonymous access only.', 'Service HTTP local de test. Accès anonyme uniquement.', 'Lokaler HTTP-Testdienst. Nur anonymer Zugriff.'],
  git_layout: ['仓库中有不受支持的路径、链接或配置。请先在桌面 Git 中检查。', '倉庫含不支援的路徑、連結或設定。請先在桌面 Git 檢查。', 'Unsupported paths, links or settings. Check the repository with desktop Git.', 'Chemins, liens ou paramètres incompatibles. Vérifiez le dépôt sur ordinateur.', 'Nicht unterstützte Pfade, Links oder Einstellungen. Repository am Desktop prüfen.'],
  git_no_head: ['找不到仓库或提交，请先初始化并提交。', '找不到倉庫或提交，請先初始化並提交。', 'Initialize the repository and create a commit first.', 'Initialisez le dépôt et créez un commit.', 'Repository initialisieren und ersten Commit erstellen.'],
  git_dirty: ['有未提交的修改或冲突，请先处理再更新文件。', '有未提交的修改或衝突，請先處理再更新檔案。', 'Commit local changes and resolve conflicts before updating files.', 'Validez les modifications et résolvez les conflits avant la mise à jour.', 'Lokale Änderungen committen und Konflikte vor dem Aktualisieren lösen.'],
  git_branch: ['分支名称无效或存在歧义。', '分支名稱無效或有歧義。', 'Invalid or ambiguous branch name.', 'Nom de branche incorrect ou ambigu.', 'Ungültiger oder mehrdeutiger Branchname.'],
  git_empty: ['没有可提交的更改。', '沒有可提交的變更。', 'Nothing to commit.', 'Aucune modification à valider.', 'Keine Änderungen für einen Commit.'],
  git_identity: ['请先设置提交者姓名和邮箱。', '請先設定提交者姓名和信箱。', 'Set the commit author’s name and email first.', 'Indiquez le nom et le courriel de l’auteur.', 'Zuerst Name und E-Mail des Autors festlegen.'],
  git_error: ['Git 操作失败，请检查仓库和目录权限。', 'Git 操作失敗，請檢查倉庫與目錄權限。', 'Git operation failed. Check the repository and folder access.', 'Échec de Git. Vérifiez le dépôt et les autorisations.', 'Git-Vorgang fehlgeschlagen. Repository und Ordnerzugriff prüfen.'],
  git_owner: ['无法确认目录所有者，请重新选择笔记库。', '無法確認目錄擁有者，請重新選擇筆記庫。', 'Could not verify folder ownership. Select the vault again.', 'Propriétaire du dossier inconnu. Sélectionnez le coffre à nouveau.', 'Eigentümer unbekannt. Ordner erneut auswählen.'],
  git_busy: ['另一个 Git 操作正在进行。', '另一項 Git 操作進行中。', 'Another Git operation is in progress.', 'Une autre opération Git est en cours.', 'Ein anderer Git-Vorgang läuft bereits.'],
  git_url: ['请使用不含账号、令牌和查询参数的 HTTPS 仓库地址。', '請使用不含帳號、權杖及查詢參數的 HTTPS 倉庫網址。', 'Enter an HTTPS repository URL without credentials or query parameters.', 'Utilisez une URL HTTPS sans identifiants ni paramètres.', 'HTTPS-URL ohne Anmeldedaten oder Abfrageparameter eingeben.'],
  git_remote: ['找不到远端仓库，请检查地址和访问权限。', '找不到遠端倉庫，請檢查網址和存取權限。', 'Remote repository not found. Check the URL and access.', 'Dépôt distant introuvable. Vérifiez l’adresse et les droits.', 'Remote-Repository fehlt. Adresse und Zugriff prüfen.'],
  git_remote_branch: ['找不到目标分支。请先抓取，再从分支列表中选择远端分支。', '找不到目標分支。請先擷取，再選取遠端分支。', 'Branch not found. Fetch first, then choose a remote branch.', 'Branche introuvable. Récupérez puis choisissez une branche distante.', 'Branch fehlt. Zuerst abrufen, dann einen Remote-Branch auswählen.'],
  git_auth: ['登录失败，请检查用户名、令牌和仓库权限。', '登入失敗，請檢查使用者名稱、權杖與權限。', 'Sign-in failed. Check username, token and repository permissions.', 'Échec de connexion. Vérifiez identifiant, jeton et droits.', 'Anmeldung fehlgeschlagen. Benutzername, Token und Berechtigungen prüfen.'],
  git_network: ['连接失败或超时，请检查网络和仓库地址。', '連線失敗或逾時，請檢查網路和倉庫網址。', 'Connection failed or timed out. Check the network and URL.', 'Connexion impossible ou expirée. Vérifiez le réseau et l’adresse.', 'Verbindung fehlgeschlagen oder Zeitlimit erreicht. Netzwerk und Adresse prüfen.'],
  git_redirect: ['已阻止重定向。请核对并填写仓库的最终 HTTPS 地址。', '已阻擋重新導向。請填寫倉庫的最終 HTTPS 網址。', 'Redirect blocked. Check the final HTTPS repository URL.', 'Redirection bloquée. Vérifiez l’adresse HTTPS finale du dépôt.', 'Weiterleitung blockiert. Endgültige HTTPS-Adresse prüfen.'],
  git_protocol: ['未收到有效的 Git 响应，请检查仓库地址和服务。', '未收到有效的 Git 回應，請檢查網址與服務。', 'Invalid Git response. Check the repository URL and service.', 'Réponse Git incorrecte. Vérifiez le dépôt et le service.', 'Ungültige Git-Antwort. Adresse und Dienst prüfen.'],
  git_changed: ['分支、提交或远端已变化，请刷新后重新确认。', '分支、提交或遠端已變更，請重新整理並確認。', 'Branch, commit or remote changed. Refresh and review again.', 'Branche, commit ou dépôt modifié. Actualisez et vérifiez à nouveau.', 'Branch, Commit oder Ziel geändert. Aktualisieren und erneut prüfen.'],
  git_non_ff: ['无法快进。请先抓取并检查分支，再选择「拉取（合并）」。', '無法快轉。請先擷取並檢查分支，再選擇合併拉取。', 'Cannot fast-forward. Fetch and review branches before pulling with merge.', 'Avance rapide impossible. Vérifiez les branches avant de fusionner.', 'Kein Fast-Forward möglich. Branches vor dem Zusammenführen prüfen.'],
  git_rejected: ['远端拒绝了推送，请检查分支保护和写入权限。', '遠端拒絕推送，請檢查分支保護與寫入權限。', 'Push rejected. Check branch protection and write access.', 'Envoi refusé. Vérifiez les protections et droits d’écriture.', 'Push abgelehnt. Branchschutz und Schreibrechte prüfen.'],
  git_check_push: ['无法确认推送结果。请先抓取并核对远端提交，再决定是否重试。', '無法確認推送結果。請先擷取並核對遠端提交。', 'Push result uncertain. Fetch and verify the remote commit before retrying.', 'Envoi incertain. Vérifiez le commit distant avant de réessayer.', 'Push-Ergebnis unklar. Vor erneutem Push abrufen und Remote-Commit prüfen.'],
  git_check_tracking: ['本地版本已更新，但未能设置上游。请刷新后检查分支。', '本機版本已更新，未能設定上游。請重新整理並檢查分支。', 'Files updated, but upstream setup failed. Refresh and check the branch.', 'Fichiers mis à jour, suivi non configuré. Vérifiez la branche.', 'Dateien aktualisiert, Upstream fehlt. Branch prüfen.'],
  git_unrelated: ['两个分支没有共同的提交历史，已停止合并。', '分支沒有共同歷史，已停止合併。', 'Merge stopped because the branches have no common history.', 'Fusion arrêtée. Aucun historique commun.', 'Merge gestoppt. Kein gemeinsamer Verlauf.'],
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
  plugin_rule: ['本次允许自动替换刚输入的文字', '本次允許自動取代剛輸入的文字', 'Allow automatic replacement of newly typed text for this session', 'Autoriser le remplacement automatique du texte saisi pendant cette session', 'Neu eingegebenen Text in dieser Sitzung automatisch ersetzen lassen'],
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
  restoreAs: ['原位置已被占用，请用新名称恢复', '原位置已被占用，請以新名稱復原', 'Name in use. Restore under another name', 'Nom déjà pris. Restaurer sous un autre nom', 'Name vergeben. Unter anderem Namen wiederherstellen'],
  restoreName: ['请输入单个名称，并保留原扩展名。', '請輸入單一名稱，並保留原副檔名。', 'Enter a name without a path and keep the original extension.', 'Entrez un nom sans chemin et gardez l’extension d’origine.', 'Namen ohne Pfad eingeben und die Dateiendung beibehalten.'],
  binEmpty: ['回收站是空的', '回收筒是空的', 'Trash is empty', 'La corbeille est vide', 'Papierkorb ist leer'],
  binHint: ['恢复到原位置，保留已有的同名文件。', '復原至原位置，保留已有的同名檔案。', 'Restore to the original location. Existing files are kept.', 'Restauration à l’emplacement initial sans écraser de fichier.', 'Am ursprünglichen Ort wiederherstellen. Vorhandene Dateien bleiben erhalten.'],
  temporary: ['仅本次打开', '僅本次開啟', 'Open once', 'Ouvrir une fois', 'Einmal öffnen'],
  temporaryHint: ['系统只授予本次访问权限。保存会直接写入所选文件夹，重启应用后需要重新选择。', '系統只授予本次存取權限。儲存會直接寫入所選資料夾，重啟後需重新選擇。', 'The system granted temporary access. Edits are saved to the selected folder. Select it again after restarting.', 'Accès temporaire uniquement. Les modifications sont enregistrées dans le dossier. Sélectionnez-le à nouveau après le redémarrage.', 'Nur temporärer Zugriff. Änderungen werden im Ordner gespeichert. Nach dem Neustart erneut auswählen.'],
  scratch: ['本机草稿', '本機草稿', 'On this device', 'Sur cet appareil', 'Auf diesem Gerät'],
  newNote: ['新建笔记', '新增筆記', 'New note', 'Nouvelle note', 'Neue Notiz'],
  browseNotes: ['浏览笔记', '瀏覽筆記', 'Browse notes', 'Parcourir les notes', 'Notizen ansehen'],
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
  MESSAGES[locale]['att.preview'] = labels['att.preview'][i]
  MESSAGES[locale]['cmd.app.revealFile'] = MESSAGES[locale]['menu.revealInFolder'] = labels.locate[i]
  MESSAGES[locale]['menu.copyPath'] = labels.relative_path[i]
  Object.assign(MESSAGES[locale], {
    'git.engineBuiltin': 'libgit2 · HarmonyOS',
    'git.engineBuiltinTip': labels.git_once[i],
    'git.fetchTipBuiltin': labels.git_review_fetch[i],
    'git.pushTipBuiltin': labels.git_review_push[i],
    'git.mergeTipBuiltin': labels.git_review_merge[i],
    'git.remoteUrlPh': 'https://git.example.org/team/notes.git',
    'git.credHint': '',
  })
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

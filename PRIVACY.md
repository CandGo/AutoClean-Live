# 隐私与权限 · Privacy and permissions

**安装时**：`setup.py --download` 从 Hugging Face 和 jsDelivr 下载 [清单](assets.json) 中的静态文件。这些服务及其下载节点会收到常规网络请求信息，例如 IP 地址。`--check` 和 `--from-dir` 不主动联网。

**运行时**：点击开始后，扩展仅处理选中标签页的声音，不请求麦克风或系统音频。音频、识别文本和可选的画面缓冲在内存中处理，不导出录音，不发送给云服务。字幕会显示在页面上，旁人或屏幕共享可能看到。访问的网页本身仍可联网。请只处理有权使用的内容。

**保存与清除**：消音词（含分类和停用状态）、放行短语和选项保存在当前浏览器的扩展本地存储，不使用网页存储或浏览器同步。停止不会清除这些设置。导入的文件只在本机读取。要删除所有消音词，在管理页点「清空词表」；要删除放行短语，清空放行框后点「开始」或「管理」。卸载扩展可移除其本地设置。模型文件保留在安装目录，可手动删除。

**Setup:** `setup.py --download` requests the static files in [assets.json](assets.json) from Hugging Face and jsDelivr. These services and their download hosts receive ordinary request metadata such as your IP address. `--check` and `--from-dir` do not initiate network requests.

**Runtime:** After you click Start, the extension processes audio from the selected tab, not microphone or system input. Audio, transcripts and optional video frames are buffered in memory. The extension neither exports recordings nor sends this content to cloud services. Captions are visible on the page and may appear in screen shares. The website itself may still use the network. Only process material you are authorized to use.

**Retention:** Keywords (including categories and disabled entries), exceptions and preferences are saved in extension-local storage, not page storage or browser sync. Stopping does not clear them. Imports are read locally. Use **Clear all** in the keyword manager to remove all keywords. Empty the Exceptions field and click **Start** or **Manage** to clear exceptions. Uninstalling the extension removes its settings. Downloaded files remain in the installation directory until removed.

| Permission | 用途 / Purpose |
| --- | --- |
| `activeTab` | 用户主动选择当前页 / Temporary access to the page you select |
| `tabCapture` | 获取选中页的音频 / Capture that tab’s audio |
| `scripting` | 显示字幕、状态与可选画面 / Add captions, status and optional delayed video |
| `storage` | 本地保存选项和词表 / Remember settings and lists locally |

没有永久网站访问权限、下载权限或外部消息入口。No persistent host permissions, downloads permission or external messaging endpoint.

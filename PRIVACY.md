# 隐私与权限 · Privacy and permissions

**默认本地处理。** 仅采集主动选择的标签页，不采集系统麦克风或其他窗口。识别、消音、画面缓冲和已安装的本地翻译模型在浏览器内运行。访问的网页本身仍可联网。字幕、词表窗口与命中日志会显示在屏幕上，屏幕共享或录屏时可能可见。只处理有权使用的内容。

**可选云服务。** 🔑 打开扩展自己的设置页，只有在此输入密钥并授权，才可调用 DeepSeek。密钥保存在 `chrome.storage.session`，不写入源码、网页存储或浏览器同步。启用云端润色、云端翻译或随 Seaco 润色启用的热词学习时，可能发送未打码的识别文本、上下文、识别提示及纠错词，可能产生费用。不会向该接口发送原始音视频。可在设置中点「清除并撤销」停止后续访问；已发出的请求无法追回。

**保存与清除。** 词表、放行短语、面板偏好及学到的纠错词保存在扩展本地存储。停止不等于删除。卸载扩展可移除其本地设置。模型与用户选择导出的文件留在磁盘上，需另行删除。点「⏺样」并确认后，扩展会临时保留最多约 10 分钟的未消音原声和字幕，结束采样、正常停止或到达上限时请求下载 WAV 和 JSON。字幕打码不保护导出文件。

**安装。** `setup.py --download` 从资源清单指定的 Hugging Face、GitHub 和 jsDelivr 下载文件。服务及其下载节点可收到 IP 等常规网络信息。`--check` 和 `--from-dir` 不主动联网。

**Local by default.** The extension processes the selected tab, not microphone input or other windows. Recognition, filtering, video buffering and installed offline translation models run in the browser. The website itself may still use the network. Captions, the manager and the match log can appear in screenshots or screen shares. Only process media you are authorized to use.

**Optional cloud.** The key button opens an extension settings page. DeepSeek access requires a user-provided key and permission. The key stays in `chrome.storage.session`, not source files, page storage or browser sync. Cloud polishing, cloud translation and Seaco vocabulary learning with polishing can send unmasked text, context, recognition hints and corrections, not raw audio or video. Charges may apply. Click **Revoke** to remove the key and permission. Requests already sent cannot be recalled.

**Retention.** Keywords, exceptions, preferences and learned corrections persist in extension-local storage until cleared or uninstalled. Stopping does not erase them. After you confirm sampling, up to approximately ten minutes of original audio and captions are buffered for WAV and JSON download on sampling completion, a normal stop or the time limit. Caption masking does not protect exports. Model files and exports remain on disk until deleted separately.

**Setup.** Downloads contact Hugging Face, GitHub and jsDelivr or their delivery networks, which receive normal request metadata such as IP addresses. `--check` and `--from-dir` do not require network access.

| Permission | 用途 / Purpose |
| --- | --- |
| `activeTab`, `scripting` | 在用户选择的页面显示悬浮面板和视频缓冲层 / Inject controls and optional video rendering on the selected page |
| `tabCapture` | 获取选中页的音频 / Capture that tab’s audio |
| `storage` | 保存词表、设置及会话状态 / Store preferences, lists and session state |
| `downloads` | 用户确认后导出 WAV 和 JSON / Export confirmed samples |
| `https://api.deepseek.com/*` (optional) | 仅在用户授权后访问云服务 / Opt-in cloud access |

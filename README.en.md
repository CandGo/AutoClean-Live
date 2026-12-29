# AutoClean Live

[简体中文](README.md) · **English** · [Privacy and permissions](PRIVACY.md) · [Third-party notices](THIRD_PARTY.md)

Replace selected words with a beep and see live captions while watching a stream or video in Chrome. Chinese and English speech recognition runs on your computer. No API key, cloud account or background server is required.

> **This changes local playback only.** It does not filter a broadcast, microphone input or what other viewers hear. Speech recognition can miss words or flag innocent phrases. Do not rely on it as your only moderation tool.

## Demo

The speaker says `不用看我也知道` (“I know even without looking”). With `不用看` (“without looking”) set as the keyword, a beep replaces the first three syllables and dots hide the corresponding characters.

| Captions only | Beep + Mask captions |
| :---: | :---: |
| ![Original caption: 不用看我也知道, no hits](docs/images/captions.jpg) | ![Masked caption: ···我也知道, one hit and no late detections](docs/images/masked.jpg) |
| `不用看我也知道` | `···我也知道` |

Both screenshots use the same local recording replayed offline. The extension generated the captions and hit counts. The footage was cropped and blurred for privacy.

## Quick start

You need desktop Chrome 116+, Python 3.9+ for one-time setup and about 250 MB of disk space. No pip packages or Node.js installation are required to use the extension.

1. [Download the source ZIP](https://github.com/CandGo/AutoClean-Live/archive/refs/heads/main.zip) and extract it, or clone this repository. Open a terminal in the folder containing `setup.py`.
2. Download and verify seven files, about 210 MB in total. On Windows, replace `python3` with `py`.

   ```sh
   python3 setup.py --download
   python3 setup.py --check
   ```

3. Look for seven `OK` lines. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select **`extension/`**, not the repository root. Keep that folder in place.
4. On an ordinary web page, play audio or video you have permission to use. Click the extension icon, enter one keyword per line and click **Start**. Try the default 1.2-second delay first. Leave the pinned engine tab open while listening.
5. Click **Words** on the overlay to manage keywords during playback. Click **Stop** on the overlay or in the toolbar popup before changing other settings. Closing the engine tab also stops processing. Only one tab is processed at a time.

## Keyword manager

Click **Manage** in the popup or **Words** on the playback overlay. The manager opens in a separate tab. Changes are saved locally and apply to new speech without restarting playback.

![Keyword manager with sample categories, search, edit and batch controls](docs/images/keywords.png)

- **Individual keywords:** Add, rename, move or delete a keyword. Uncheck it to disable it without losing its category. The popup lists only enabled keywords.
- **Batch changes:** Filter by category, search term or status. The checkbox above the list toggles only those results. **Clear all** removes every keyword, including hidden and disabled entries.
- **Import:** Paste one keyword per line or choose a local UTF-8 `.txt` file (up to 500 KB). Use `# ===== Shopping =====` for category headings. Other `#` comments, categories marked ⚠, duplicates and oversized entries are skipped. Limits: 80 UTF-16 code units per keyword and 4,000 keywords in total. The screenshot shows examples, not bundled platform lists.

### Demo settings

Enter `不用看` under **Keywords**, set **Delay** to **1.2 seconds**, enable **Beep** and **Mask captions**, then click **Start**. For an English clip, try `example` with the phrase “Here is an example.” Masking applies to whole recognition tokens, so spacing can vary.

<img src="docs/images/settings.png" width="340" alt="AutoClean Live popup with the keyword 不用看, a 1.2-second delay, Beep and Mask captions enabled">

### Settings reference

| Setting | Behavior |
| --- | --- |
| Keywords / Exceptions | One entry per line, case-insensitive substring matching. The only defaults are `测试词` and `example`. To allow `testing` while filtering `test`, put `testing` in Exceptions. Lookahead is brief; late continuations may still trigger a beep. |
| Delay | Choose 0.8, 1.2, 1.6, 2.0 or 3.0 seconds. Shorter delays leave less time for recognition. **Late** counts beep windows estimated to have already started playing when detected. |
| Beep / Mask captions | Independent switches. Turn off beeps for captions only. Playback is still buffered. Disable all keywords to turn off matching. |
| Delay video (beta) | Off by default. Attempts to delay the main video to match the audio. Uses extra memory and may not work with cross-origin players, protected content, fullscreen or background tabs. |

## Troubleshooting

- **Interrupted download?** Repeat `--download`. Verified files are skipped. Setup needs access to Hugging Face and jsDelivr. For an offline installation, copy `extension/models/` and `extension/vendor/` from a prepared machine and run `python3 setup.py --check`, or run `python3 setup.py --from-dir X` where `X` contains both subfolders.
- **No sound or captions?** Stop, unmute the player, check its volume and verify the assets. Refresh the HTTP(S) page and start again from the toolbar. Chrome internal pages and other restricted pages such as the extension store are unsupported. Reload the extension after updating its files.
- **Black video or poor sync?** Stop and toggle **Delay video**. Leave it off for incompatible players; the original picture will lead the delayed sound. Close other CPU-heavy tabs. Processing stops if the recognition backlog exceeds roughly five seconds and unfiltered audio may resume.

## Architecture and testing

`tabCapture` feeds two audio graphs. One produces 16 kHz mono features for a streaming Zipformer transducer. The other buffers stereo playback in an AudioWorklet and substitutes a 1 kHz beep at matched timestamps. Captions and the optional video buffer follow the selected delay. This version excludes cloud text processing, translation, recording export and broadcast tools.

```sh
node --test tests/core.test.cjs
```

The tests require Node.js 20+ but no model downloads. They cover phrase matching, exceptions, feature extraction, stereo timing at two sample rates, beeps and permissions. Isolated Chromium tests used synthetic media and a local recording in place of live tab capture. Toolbar authorization on a real site and speech accuracy still need manual verification. Please keep private recordings and credentials out of bug reports.

[MIT](LICENSE) © CandGo. Models and runtimes have [separate licenses](THIRD_PARTY.md).

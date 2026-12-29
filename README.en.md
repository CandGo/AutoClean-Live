# AutoClean Live

[简体中文](README.md) · **English** · [Privacy and permissions](PRIVACY.md) · [Third-party notices](THIRD_PARTY.md)

Replace selected words with a beep and see live captions while watching a stream or video in Chrome. **v4.3.5** uses the original Chinese floating controls and keyword manager on the video page rather than the 1.x toolbar popup. Recognition and filtering run locally by default. No API key or background server is required.

> This changes your playback only, not a broadcast, microphone input or what other viewers hear. Recognition can miss words or flag innocent phrases. **Translation mode suspends beeps.**

## Demo

The speaker says `不用看我也知道` (“I know even without looking”). With `不用看` (“without looking”) enabled, the extension beeps over those syllables and masks the first three characters.

| Keyword disabled | Keyword enabled |
| :---: | :---: |
| ![Original caption: 不用看我也知道](docs/images/captions.jpg) | ![Masked caption and the matching keyword in the floating panel](docs/images/masked.jpg) |
| `不用看我也知道` | `···我也知道` |

These screenshots use audio and a cropped, blurred frame from the same local recording in an isolated browser. The extension generated the captions and match log.

## Keyword manager

Click **📝词** on the floating panel. Type a keyword and press Enter to add it. Click a word to rename it, click a category to filter, or check a box to toggle a single word or a whole group. Edits are saved locally and apply to subsequent speech without stopping the stream.

![Keyword manager on the left, live controls and match log on the right](docs/images/keywords.jpg)

- **📥包 (Import):** Choose local UTF-8 TXT files, one keyword per line. Use `# ===== Shopping =====` for category headings. Duplicates, comments, groups marked ⚠ and entries outside 2–80 UTF-16 code units are skipped. Limit: 500 KB per file and 4,000 total entries after import.
- **🔑 → Exceptions:** Allow a longer phrase containing a keyword. A partial streaming match may trigger a beep before the exception is complete.
- The only examples included are `测试词` and `example`. No personal or platform lists are bundled. `extension/lists/hotwords.txt` contains recognition hints, not blocked words.

## Install or upgrade from 1.x

You need desktop Chrome 116+ and Python 3.9+ for setup. The default installation uses the Python standard library, downloads about 450 MB and needs roughly 1 GB of free space. Python is not used during playback.

1. [Download the ZIP](https://github.com/CandGo/AutoClean-Live/archive/refs/heads/main.zip) and extract it, or clone this repository. Open a terminal in the folder containing `setup.py`. To upgrade, stop the old version and keep the same extension path and Chrome profile. **Do not uninstall first.**
2. Run the following commands. On Windows, replace `python3` with `py`. Setup contacts Hugging Face, GitHub and jsDelivr. Verified files are skipped on subsequent runs.

   ```sh
   python3 setup.py --download
   python3 setup.py --check
   ```

3. Look for ten `OK` lines. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select **`extension/`**. For an in-place upgrade, click **Reload** and refresh the video page. The first engine launch migrates 1.x keywords, disabled entries and exceptions if the extension ID is unchanged.
4. Play media you have permission to use on an ordinary website, then click the toolbar icon. Leave the pinned **AC4 Hub** tab open. Click **停止** to stop. Close the hub to unload models. Use one tab at a time.

## Floating controls

| Control | Behavior |
| --- | --- |
| 字幕 (Captions) | Switch between the panel and floating captions. Drag to reposition. Set separate sizes and colors for the original and translation. |
| 脱敏 / 哔 (Mask / Beep) | Toggle caption masking and audio replacement separately. Playback stays buffered. The panel log can still show matched words. |
| 延迟/同步 (Delay) | Choose 0.6, 0.8, 1.0, 1.2, 1.5, 2.0 or 3.0 seconds. Start at 1.2. The experimental 0.6 setting predicts prefixes and can cause false positives. Changes briefly restart playback processing. |
| 画音微调 (Video offset) | Adjust video by ±100 ms. Double-click the value to reset. Cross-origin, protected, fullscreen or background players may not support video buffering. |
| 字幕引擎 (Engine) | Zipformer handles streaming matches. At 2 seconds or more, SenseVoice finalizes captions. Paraformer and Seaco are optional. |
| 🌐译 (Translation) | Suspends beeps, selects SenseVoice and uses at least 2 seconds of delay. Enable floating captions for bilingual text. Local English/Japanese to Chinese requires additional models. |
| 🔑 / ✨润色 (Settings / Polish) | Open extension settings to opt into cloud services. Unmasked text may be sent and charges may apply. See [Privacy](PRIVACY.md). |
| ⏺样 (Sample) | After confirmation, captures up to ten minutes of **unfiltered** tab audio and captions. Click again or stop normally to download WAV and JSON. Keep recordings private. |

## Optional models

The default package uses Zipformer, SenseVoice, Silero VAD and ONNX Runtime Web. The following additions are optional:

```sh
# Paraformer without the optional punctuation model
python3 setup.py --download --with-models paraformer
# English to Chinese: SentencePiece converts the tokenizer during setup
python3 -m pip install sentencepiece
python3 setup.py --download --with-models mt-en
```

Bring your own compatible local files for Seaco (`seaco`), punctuation (`punct`) and Japanese to Chinese (`mt-ja`). Directory `X` should contain `models/` and `vendor/` directly. See the [base](assets.json) and [optional](optional-assets.json) manifests for filenames, sizes and SHA-256 digests. Select only groups you have. All resources together take about 1.57 GB.

```sh
python3 setup.py --from-dir X --with-models seaco punct mt-ja
python3 setup.py --check --with-models seaco punct mt-ja
```

Reload the extension after installation. If an engine is unavailable, switch back to SenseVoice. For missing audio, unmute the player, verify assets, refresh the page and restart from the toolbar. Chrome internal pages and extension stores are not supported.

## Testing

`node --test tests/core.test.cjs` (Node.js 20+, no models required) covers matches, exceptions, migration, audio features, stereo beep timing and permissions. The offline demo substitutes local media for tab capture. Real-site authorization, timing and recognition quality vary. Keep private recordings and credentials out of bug reports.

[MIT](LICENSE) © CandGo. Third-party assets have [separate licenses](THIRD_PARTY.md).

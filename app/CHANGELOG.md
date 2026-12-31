# Changelog

User-visible changes to Shuddhalekhan are tracked here as a human-maintained
project history. Release versions and GitHub release notes are derived from Git
tags and commit history, not from this file. Keep new entries under
**Unreleased** until a human-approved release is created.

## Unreleased

- Agent History, Settings Home and the command palette open faster when recent Agent runs had large tool results: the run list no longer loads that text.
- Agent answers stay smooth while they stream in: a long answer no longer slows down with each new word, and the card updates at most ten times a second.
- With memory on, Agent Mode answers without waiting for memory: the answer shows Done, with Dismiss and reply, as soon as it is written, and anything it learns is saved a moment later. A note on the answer says if the save failed.
- On Windows, Linux and iOS, Google Cloud Speech-to-Text dictations after the first one arrive sooner. Google's sign-in is reused for up to about an hour instead of being repeated before every recording, most noticeably on slow connections.
- Cloud Dictation and Agent Mode voice commands upload about a tenth as much audio to OpenAI, Azure Speech, Google Cloud Speech and Sarvam, encoded as Opus while you speak, so the text arrives sooner on slow connections. Local and self-hosted engines still receive the same WAV as before.
- Cloud Dictation and Agent Mode with OpenAI or Sarvam send the audio while you speak instead of after you stop, so the text arrives sooner and long recordings no longer take longer to upload. While you record, no audio is sent until the app hears sound loud enough to be speech, but a recording you cancel after that may already have been partly sent. If sending fails midway, the whole recording is sent when you stop, as before.
- On iOS, Agent Mode connects to your MCP servers at the same time, so a command with several servers reaches the model sooner. Servers behind the same address still connect one after another. A server that fails still stops the command with its name in the error.
- iPhone dictation and agent commands send about a fifth of the data to OpenAI, Google Cloud Speech and Sarvam, so they finish sooner on slow connections.
- On Windows and Linux, you can no longer break a local speech model's GPU setup by deleting its CPU files in Settings. Except for Parakeet, both run the same model file, so it can be deleted there only once the GPU files are gone.
- On Windows and Linux, a recording is no longer lost when another program, such as a virus scanner, briefly blocks deleting its temporary audio file. The app deletes the leftover file the next time it starts.
- On Windows and Linux, Dictation and Agent Mode record from the microphone you picked in Settings. They could record from the system default instead, even with your microphone plugged in. If the one you picked is unplugged, the system default is still used.
- The website is redesigned. You can tap or hold a button to try Dictation, answer an Agent Mode approval, and see the three output scripts and the iPhone keyboard.
- Updated the desktop runtime and WebSocket library with security fixes, and refreshed the iOS runtime and shared Agent Mode providers.
- On Windows, keys you press in other apps are held up far less by Shuddhalekhan's hotkey check, even with many agent connections set up.
- On Windows, Dictation puts back files you copied or cut in Explorer, images an app copied only as PNG, and image transparency; they used to be lost or damaged after the paste. A copied password also keeps its app's request to stay out of clipboard history. If nothing on the clipboard can be put back, such as a copied mail attachment, Dictation leaves it alone and offers the transcript to copy instead of pasting.
- On Windows and Linux X11, Dictation no longer stalls before pasting, by over a second for a large photo, when an image is on the clipboard. The image is still put back after the paste, and a very large one no longer blocks it.
- Agent Mode no longer waits about five seconds before every command when an MCP server never finishes connecting. Only the first command waits for it; a server that connects later still shows up in the next command.
- On Windows, Linux and iOS, a reply to a long Agent Mode command no longer searches again for the tools that command already found, so it answers sooner.
- Agent Mode answers start sooner after you stop talking, and so does Dictation with the formatter on desktop and cloud Dictation on iOS: the app connects to the service while you speak or while your speech is recognized.

- On Windows and Linux, Managed Local can now run any of 55 offline speech models, not just Parakeet and Granite. Settings › Transcription lists Whisper, Moonshine, Canary, Qwen3-ASR, SenseVoice and more with their languages, accuracy grade, speed and download size; search, filter by language, sort by size, accuracy or speed, or show only downloaded models. Download switches to the model once it is ready, a download in progress can be cancelled, and multilingual models transcribe the spoken language you choose.
- On iOS, Home switches between Dictation and Agent with a native segmented control and opens Settings from a gear, under a large Draft or Agent title. Settings, onboarding and the keyboard pages say less: short footers, no repeated explanations.
- On iOS, swipe typing reads hurried, loose swipes better. When even the best match lies well off your path, the keyboard leans more on which word fits the sentence, and a swipe that starts between keys can now start on any of the five nearest. Neat swipes are read about as accurately as before.
- On iOS, autocorrect learns how you spell Hindi, Marathi and English in English letters, so a word you write your own way ("aahey") is left alone and slips near it are read as it. Learn My Spellings is on by default; it learns from words you leave as typed, retype, pick, or put back, never from swiped words or in password, email or web address fields. Settings › Keyboard › Typing Intelligence shows the words it learned, what it changed and how often you go back to fix a word, and can turn it off or erase it. Only single words and counts are kept, on your iPhone, and stay out of backups. It needs Hindi and Marathi Typing on, and Full Access to remember between uses.
- On iOS, the keyboard can learn where you tap, so autocorrect reads your near-misses better. Turn on Learn Where I Tap in Settings › Keyboard › Typing Intelligence; it starts after a few hundred taps over three typing sessions (each time the keyboard opens or you move to another field), never corrects a word autocorrect would leave alone with the standard key centres, and keeps only per-key averages on your iPhone. The page shows its progress and, per key, the average spot your taps land and how far its target moved, and Reset Tap Learning erases it. With Full Access, open Shuddhalekhan in the settings field to apply changes and refresh the report with the microphone off. The keyboard keeps learning after the first 400 accepted taps and while you type in other apps.
- On iOS, the English keyboard now also reads Hindi and Marathi typed in English letters ("kasa ahe", "nahi yaar"), by tap and by swipe, mixed with English in the same message. Swipes are read by a small neural network together with the shape matching used before, and autocorrect uses another to decide when to change a word. Everything runs on your iPhone. To go back to English only, turn off Hindi and Marathi Typing in Settings › Keyboard, then open Shuddhalekhan in the Try It field with Full Access.
- On iOS, you can turn off the keyboard's autocorrect in Settings › Keyboard.
- On iOS, Home now opens to an editable draft with Style and Vocabulary shortcuts. Settings now puts Done, Save and Cancel in the navigation bar. Add another take, undo the last one, copy or share the result, or send the edited draft to Agent Mode. The recorder stays within reach as you scroll. Try keyboard dictation directly in Settings. The keyboard shows when the mic is ready, elapsed time, and when it’s transcribing, with larger touch targets for cancel and finish.
- On the iOS keyboard, Learn how I type now remembers words you keep across keyboard sessions, not only within one: once you have undone autocorrect on a word, or tapped what you typed, twice (a Hinglish "nahi", say), autocorrect leaves it alone and swipe typing offers it as one of your words. A kept word you later fix into another word twice is forgotten, even one you kept twice in a single session, so autocorrect fixes it again. Keeping a word in a username, password or one-time-code field no longer adds it to the words the keyboard learned.
- Release notes now open with a short summary of what changed for you. On GitHub the full list of changes is folded below it; on Windows and Linux, What's New and the update dialog show just the summary.
- On Windows and Linux, Agent History shows how every command ended. Each reply appears in the run with its own answer, status or error, in order, and the run list counts the replies. A reply cancelled before the agent started on it still shows what you asked, and taking over the agent browser shows as that turn's answer, as it does on the card. Answers are now kept after the agent used Browser Use or Computer Use, which used to leave the run blank; runs from before this version still say their answer was not saved.
- On Windows and Linux, each turn in Agent History shows the path the agent took: open it to see what the agent said between steps (kept only until it uses Browser Use or Computer Use, since it may quote the page or window), each tool it called with what it was for (a search query, a page, a file), and whether that call finished, failed or was denied, with its approval and how long it took. The turn's header counts its tool calls, approvals, time and tokens. The full event log is still there under Raw events. Tool results are now stored once instead of twice, so History takes less disk space.
- On Windows and Linux, deleting or removing something in Settings now asks first, and the button is red. This covers downloaded speech model files, dictionary words, saved API keys, cleared shortcuts, disconnecting ChatGPT, the Computer Use and Browser Use helpers, plugin directories, memory facts and single Dictations, so one stray click no longer means downloading a model again. Focus returns to the button when you cancel.
- On Windows and Linux, the Settings sidebar is down to six entries: Home, Transcription, Shortcuts & Mic, Agent, History and About. The Agent page lists everything the agent can use (MCP servers, Computer Use, Browser Use, Plugins, Skills, Memory) with its state, and each opens its page, which leads back to Agent. History switches between Dictation and Agent runs. Search (Ctrl K) still jumps to any page.
- On Windows and Linux, shortcuts in Settings (Home, Shortcuts & Mic, setup, search) show as small keycaps that sit in line with the text instead of large boxes.
- On Windows and Linux, Agent Mode can use a browser. Turn on Browser Use in Settings to install it; it drives its own Chrome profile, never your browser or its sign-ins, and needs Google Chrome installed. The agent asks before opening or acting on each new site, and the approval lasts for that command and its replies; a link it clicks can still take it to a new site, where it asks before its next step. While it works, a live view of the page sits in the agent card; click it to stop the agent and take over in a visible Chrome window, sign in or finish a step yourself, then reply and the agent continues from that page. Replies always continue in the same browser; a new command starts a fresh one. Removing Browser Use deletes its profile and any sign-ins in it. Between the agent's steps its page rests like a background tab, so the live view holds still until the next step, and the agent browser blocks the common ad networks (in the window you take over too), so a busy site costs far less CPU and memory. Windows on Arm is not supported yet.
- On Windows and Linux the installed app takes about 10 MB less disk space: Dictation history and Agent History now use a prebuilt SQLite (3.54.1), and the app ships only the copy your system needs.
- On Windows and Linux, signing in with ChatGPT again no longer adds another Shuddhalekhan entry to your ChatGPT apps list. The app now keeps its ChatGPT registration even when the saved sign-in can't be read, such as after switching between a dev build and the installed app.
- With Sign in with ChatGPT, Agent Mode keeps a command's model calls on one ChatGPT prompt cache, on Windows, Linux and iOS. Multi-step commands, Computer Use above all, hit the cache more often and use fewer plan credits.
- Agent Mode's Computer Use on Windows and Linux can act on an element it found by search without reading the whole window again, and after a click that opens a dialog (such as Save As) it looks for the dialog instead of clicking again.
- Agent Mode's Computer Use on Windows and Linux reads a window as a compact outline, about half the size of before, and always reads 12 levels deep instead of sometimes choosing a shallow read that missed the field it needed. Closed menus and inactive tabs are left out, and a very long text field is shortened instead of pushing the rest of the window out of view.
- Desktop and iOS screens are quieter: status dots appear only on warnings and errors, normal states such as a sent paste or a completed agent run no longer get a badge, and setup, approval, and settings copy says what happens instead of how the app is built. Approval cards and agent progress name tools in plain words (Send message) with the exact tool name kept beside it on approvals, the agent's step-limit notice is a sentence, and the iOS agent steps drop their emoji. Home says Configured, not Ready, for speech engines it has not actually reached, and ignores MCP servers you turned off. Desktop Settings also drops healthy-state badges (Installed, API key found, Settings look complete), names MCP server tools and states in plain words, shows every Agent History step by name, and no longer repeats the version on About.
- On Linux X11, starting a Dictation no longer crashes the app.
- A new Output script setting writes Hindi and Marathi in everyday Latin letters ("tu kasa aahes") instead of Devanagari, on Windows, Linux, and iOS, for Dictation and Agent Mode. The agent is asked to answer in the script you spoke in. Sarvam writes it itself; other providers' Devanagari is converted on your device. Sarvam's Transliterate and Code-mixed modes moved into this setting, and saved choices carry over.
- The iOS keyboard is now a full typing keyboard, adapted from Hex's iPhone keyboard (only the iOS keyboard comes from Hex): suggestions, autocorrect, swipe typing, emoji, accents, and trackpad selection, with no session needed to type. The microphone key at the right end of its suggestion strip dictates and the agent key at the left end asks the agent, through the same keyboard session as before. Tap to start and ✓ to stop, or hold and let go. Slide from the microphone key to pick a dictation style. Its layout follows your keyboard languages; only the English typing model ships.
- On Windows and Linux, an Agent Mode command given while a ChatGPT sign-in refreshes now uses the MCP and Computer Use settings you saved meanwhile, instead of putting back the older ones. If the agent runtime can't be launched, the app no longer shows a JavaScript crash dialog. Local speech recognition no longer starts again after it was stopped, and WhisperLiveKit live previews no longer receive audio after recognition timed out.
- On Windows and Linux X11, Dictations in quick succession no longer put your previous clipboard back between pastes, where a slow app or Remote Desktop session could read it. Your clipboard comes back once, after the last one, and the next Dictation no longer waits for it to be restored and copied again. A Dictation right after a clipboard that could not be restored now pastes once the clipboard is free, instead of being refused. On Windows, a Dictation that finds the clipboard busy in another app now offers Retry Paste.
- Desktop first-run setup now ends with a practice field: press your Dictation shortcut (the page says whether to hold it or press it twice), speak, and the text lands right there through the normal paste. Setup finishes only when that Dictation is actually inserted, and stays on screen to show it until you open Settings. If the shortcut or text insertion isn't working, the page links straight to the fix, and Back to setup returns you to the field. A successful Retry Paste now also finishes setup.
- On Windows and Linux, local speech recognition on Auto remembers an NVIDIA GPU that failed, so after a restart it starts on the CPU instead of trying that GPU again. Selecting NVIDIA GPU retries it, and a new driver clears it. A GPU that only ran out of memory is tried again next time.
- On iOS, the first launch explains what the app does, asks for the microphone from a tap, and offers to download Parakeet when nothing can transcribe yet, or to use an endpoint instead. The record button presses in as soon as you touch it, and while recording a halo follows your voice (it holds still under Reduce Motion). VoiceOver now hears status changes, but never while the microphone is open. The Shuddhalekhan keyboard has a Return key named for the field's action (Send, Search, Go, and so on) that dims while an empty field can't use it, and its keys tap lightly when Full Access is on. The dictation Live Activity counts up while recording.
- Desktop keeps a searchable History of your finished Dictations under Settings > Dictation > History, so you can find and copy one after later recordings or a restart. Each entry shows when you said it, which speech model transcribed it, and whether the paste was sent, failed, or is uncertain; open one to read all of it, including the text before Corrected Dictation formatting. Delete entries one at a time or clear them all. History keeps text only, never audio or Agent Mode commands, holds up to 1,000 Dictations, and keeps them 30 days unless you choose 1, 7, or 90 days or Off. Shortening it or turning it off deletes older Dictations right away. The Agent Mode page is now named Agent History.

- Desktop Settings is Dictation-first. The sidebar leads with a Dictation group (Home, Transcription, Shortcuts & Mic), and the Agent group shows only its Agent page, with MCP, Computer Use, Plugins, Skills, Memory, and History folded away until Agent Mode is on or you unfold the group. Searching or deep-linking to a folded page opens it. Turning Agent Mode off only folds the group; credentials, MCP servers, memory, and History stay. Home hides recent agent runs while Agent Mode is off. You can now choose the microphone in Shortcuts & Mic instead of only from the tray.
- Desktop Settings shows a progress bar for every download: app updates (About), local speech model files (Transcription and first-run setup), and the Computer Use desktop helper. Model and helper downloads also show megabytes received. The darker Settings sidebar now reaches the top of the window.
- Computer Use has a YOLO mode action above its tools. Enabling it requires confirmation, then allows all non-clipboard tools without asking, with a danger notice. Turning it off immediately resets those tools to Always ask; clipboard permissions stay unchanged. Mixed permissions show Custom, with a list of unrestricted tools and a Restore approvals action.
- Desktop can keep your microphone ready between recordings, so Dictation and Agent Mode start at once, and Dictation keeps the half second before you press the shortcut (except with WhisperLiveKit's live previews). It is off by default. Turn it on under Shortcuts & Mic > Input > Keep microphone ready. While it is on, your system shows the microphone in use, and Bluetooth headsets may stay in call audio. That half second is held only in memory and sent only when you record.
- Agent Mode on Linux and Windows can now use your desktop apps: list windows, read what a window shows, fill fields, click, choose options, open apps, and quit apps (X11 apps only on Linux), through the accessibility interface screen readers use. A first-install tour under Settings > Computer Use guides you through downloading the desktop helper (agent-desktop), enabling desktop access, and choosing approvals. You can skip or replay it. Each tool asks before it runs unless you change it, and clipboard tools are off until you turn them on. Window contents are kept out of History.
- On Windows, Dictation keeps the transcript on the clipboard for half a second after pasting (3 seconds in Remote Desktop) before putting your previous clipboard back, giving slow apps and remote sessions more time to read the transcript. You can start the next Dictation meanwhile. If the previous clipboard cannot be put back, a notification says so.
- On Windows, Dictation's automatic paste no longer leaves your transcript in clipboard history (Win+V) or syncs it to your other devices. Copy transcript still adds an ordinary clipboard entry.
- Adding an MCP server in desktop Settings now keeps its ID distinct, so editing or removing it cannot affect another server with the same timestamp.
- Desktop Dictation and Agent Mode recordings now play a quiet cue when the microphone is live, when recording stops, and when a recording or paste fails. The cues are on for new installs and upgrades. Turn them off, or preview them, under Shortcuts > Input > Recording sounds.
- The desktop recording pill and the iOS keyboard show your voice as a dot field that braids as you speak and settles to a still line when you pause. On desktop the two strands follow your voice's frequencies: one swells with the lows, the other with the highs, and a brighter voice twists them tighter. Dictation stays blue with round dots, and Agent Mode stays vermilion with square dots. Transcribing keeps the same pill with a sweeping beam, and a thinking agent shows a flickering dot matrix instead of three dots. On desktop, reduced motion holds a still frame.
- Desktop Dictation now quietly drops an accidental tap of a push-to-talk shortcut (held under 300 ms), a Toggle stopped before the microphone started, and recordings with nothing but room noise in them. They no longer show a "No speech was recognized" or "No microphone audio was captured" error, or paste a made-up word like "Yeah." Toggle shortcuts and Agent Mode are unchanged.
- Desktop Dictation keeps recording briefly after you stop (200 ms, up to 600 ms while you are still speaking), so a last word said as you release the shortcut is no longer cut off.
- Launching Shuddhalekhan again while it is already running now brings up Settings instead of doing nothing.
- Agent Mode on desktop and iOS loads MCP tool definitions on demand once more than ten tools are enabled, so large MCP setups no longer fill every request with tools the command never uses.
- Agent Mode now loads a matching skill on its own when a command fits the skill's description, instead of only when you ask for the skill by name.
- Cancelling desktop Dictation now releases its renderer microphone before retiring the capture command. Stale local speech workers and paste retries cannot alter replacement work.
- Agent replies keep execution ownership separate from their shared History entry. Removing or changing an MCP server cancels its pending OAuth wait.
- Settings no longer loses a late-opening onboarding microphone, hangs when reselecting a History run, or shows an endpoint check for an edited URL. Main-owned tool discovery and approval policy changes reach open Settings windows.

- Desktop Agent Mode hotkey checks reuse the enabled state instead of rereading saved config on every keypress.

- Desktop microphone capture errors release the active recording so the next hotkey works. Tray paste preserves an ongoing recording.

- Desktop Sarvam verbatim transcription now preserves filler words when filler removal is enabled.
- Tray paste now reports the insertion policy on unsupported Wayland sessions. Linux sessions started with `startx` use X11 shortcuts when `DISPLAY` is set, matching text delivery.

### Agent
- Plugins: search Anthropic's official Claude plugin directory in Settings and install apps like Linear, Notion, Sentry, or Stripe in one click, add other GitHub plugin directories, or add a plugin folder. A plugin brings its sign-in connection and skills; removing it takes them back out.
- Agent runs can take up to 30 model steps instead of 5, keep long tool output within the model's context, and wrap up with a summary when the budget runs out. Desktop tool approvals wait five minutes instead of 30 seconds.
- Reply to an answer: use the Agent shortcut while the answer card is on screen and the agent continues that conversation. Dismiss the card to start fresh. The agent may now end with one short question when only you know the answer.
- An answer cut off at the model's output limit is labelled instead of shown as complete.
- The agent card shows its steps: what the agent said between tool calls and which tools it used. They stay visible while it works and fold above the answer, instead of being replaced by it.
- Fixed empty desktop Agent History on Linux by reading the same persistent database as the sidecar. Existing recorded runs become visible without moving or deleting them. Custom audit-directory overrides now reach the sidecar as well as History.

### Mobile
- iOS plays short recording cues in the app and in keyboard sessions. Turn them off or preview the Start sound in Settings.
- iOS Tool Approval keeps a tool's row when you switch it back to Ask Every Time, instead of hiding it until you discover tools again.
- iOS Agent Mode now runs on the same AI SDK runtime as desktop: streamed responses, 30 model steps, and replies to the answer on screen. A denied tool no longer stops the run; the agent is told and explains or tries another way.
- iOS Home keeps the record button during a keyboard session; recording ends the session, so you can reply to a keyboard command's answer in the app. The session card no longer renders with a clipped Stop button.
- Keyboard Agent Mode requests short background time to publish Live Activity progress and completion, and refreshes the latest state when reopening the app.
- Added per-tool approval policies for each MCP server: Ask every time, Always allow, or Disabled. New tools still ask. The iOS 26 system activity now receives a final-answer preview instead of a generic completion subtitle.
- Added iOS Agent Mode progress and saved final answers. iOS 26 uses the system background-processing activity without a duplicate custom card. Tool approvals arrive as notifications with authenticated Approve once, Deny, and Review arguments actions; interrupted runs never replay automatically. Final answers render as Markdown in the app. Earlier iOS versions retain the custom Live Activity and require foreground execution.
- Fixed keyboard transcription cancellation and serialized model replacement with inference. Listener startup callbacks and timeouts now stop with their session. Failed temporary audio cleanup and startup scans are logged and retried before recording again.
- Improved iOS sheet safe areas, reduced-motion behavior, option search, field focus, and recording-limit warnings. Settings now confirms discarding unsaved edits, and tool approval content stays visible during dismissal.
- Added the desktop transcription providers (OpenAI, Sarvam AI, Azure Speech, Google Cloud Speech v2, NVIDIA Speech NIM, whisper.cpp, WhisperLiveKit) and Agent Mode providers (OpenAI and Azure OpenAI with Responses or Chat Completions, OpenRouter) to the iOS app. Existing endpoints move to the custom OpenAI-compatible provider.
- On-device transcription now uses the English-only Parakeet v2 for any English language choice. Other languages use Parakeet v3 with a language hint and multilingual chunk settings. This targets English coming out in another language or script, but accuracy on Indian-accented English hasn't been measured.
- Stabilized the iOS dictation keyboard panel and added immediate key highlighting and enlarged character previews. Home prioritizes active keyboard sessions. Installed on-device speech models now prepare on launch without opening the microphone, and keyboard commands no longer send duplicate state acknowledgements.
- Fixed the iOS dictation keyboard command handoff being blocked when the recording app is in the background. Commands and results now use an authenticated connection confined to the iPhone.
- Added on-device Parakeet v3 setup and a keyboard for dictation into other apps during a microphone session. Existing endpoint settings are preserved. Added LM Studio setup guidance for voice agents over Tailscale.
- Added a standalone React Native/Expo iOS app for recording, OpenAI-compatible transcription, copy/share, and one-off voice agents with approval-gated HTTP MCP tools. Includes secure credential storage and a macOS workflow for building unsigned IPAs for Sideloadly.

### Platforms
- Linux builds: `.deb` for Ubuntu/Debian and `.rpm` for Fedora/RHEL, published with each release and updated in-app. On Wayland, Dictation preserves the final transcript for copying; automatic insertion stays unavailable until the original input context can be verified.
- KDE Plasma Wayland test builds can opt into best-effort insertion (Settings → Transcription, off by default). Setup asks KDE to allow keyboard control before it reports insertion available. Dictation pastes once into the window that was active when recording began and cancels if another window was activated. It cannot detect a change between fields in the same window. The transcript is placed on the clipboard and left there. If KWin window tracking stops, Settings stops claiming insertion is ready. GNOME and other Wayland desktops remain copy-only.
- Linux terminals (Konsole, GNOME Terminal, Ptyxis, kitty, Alacritty, foot, WezTerm, Ghostty, Tilix and others) paste with Ctrl+Shift+V by default instead of sending Ctrl+V to the shell. Per-app overrides still win.
- Upgrading the `.rpm` keeps the `shuddhalekhan` command; uninstalling no longer leaves an empty `/opt/Shuddhalekhan` tree.
- Managed Local offers NVIDIA GPU inference on Linux x64, using the upstream Linux CUDA builds of sherpa-onnx, transcribe.cpp, and NVIDIA's libraries. GPU setup needs the `unzip` command.
- Linux shortcuts use desktop portals or X11 grabs and show the actual assigned trigger in Settings. X11 paste checks the original window, respects the server's keymap, and tracks clipboard ownership. The uinput paste device and packaged udev rule are removed; input-device shortcut observation remains a reported fallback.

### Transcription
- Google Application Default Credentials now respect `CLOUDSDK_CONFIG` on Windows and Linux. Linux lookup no longer follows an inherited Windows `APPDATA` value.
- A selected microphone that is no longer available (unplugged, or chosen in a development build) no longer fails every recording; capture uses another available microphone and the tray device list returns so you can pick again.
- Empty recognition results now report that no speech was recognized instead of silently dismissing the recording, and say whether the input was nearly silent or clipping.
- Dictation shows previews automatically with streaming providers and inserts the final transcript once after stopping. Existing Live settings migrate to Dictation without changing shortcuts or provider choices; Push to Talk and Toggle both work. Corrected Dictation keeps its final formatter step.
- Microphone capture uses an AudioWorklet, bounded write credits and a private temporary spool. Finalization verifies the complete audio boundary. Cancelling aborts pending provider requests and delivery; provider settings, credentials and formatter choices stay fixed for each recording.
- The recording pill distinguishes microphone preparation from recording, and its timer and provider duration limits start when capture is ready. A disconnected microphone or revoked access ends capture and releases the input device; renderer startup also has a deadline.
- Managed Local setup includes on-device English punctuation and capitalization for CPU and NVIDIA GPU inference. Existing installations keep working and can explicitly install the remaining formatting files.
- Parakeet supports personal dictionary hints, pinned to each recording and retained through CPU fallback. Granite TurboCTC vocabulary hints remain unavailable in its native runtime.
- Transcription settings hide unsupported modes, translation, language detection, vocabulary, and cleanup controls. Provider transitions save together, and Corrected Dictation can be configured from Batch.
- Google Cloud Speech requests automatic punctuation and sentence capitalization.
- Managed Local now offers Parakeet unified English and compact Granite Speech 5 TurboCTC Q4. Each model remembers its Auto, CPU, or dedicated NVIDIA GPU preference. GPU setup is a separate download; Auto falls back to CPU when GPU startup or inference fails. Previous Parakeet CPU installs keep working until the replacement is ready, with explicit cleanup in Settings.
- Managed Local now decodes each recording once after stopping, using its original model and processor choices. This removes repeated whole-prefix work and the worker's second recording buffer. Pause segmentation remains deferred after accuracy regressions in the evaluation fixtures.
- On the dev set, the lean ONNX Runtime configuration used about 70% less CPU per transcription. Peak memory was about 120 MB lower. ONNX Runtime no longer spin-waits its worker threads or keeps decode scratch memory resident, and the local recognition runtime is updated to sherpa-onnx 2.0.1.
- Provider setup status refreshes automatically when credentials are saved or removed.
- Added Sarvam AI with Saaras v4/v3, English translation, verbatim, romanized and code-mixed output, supported language selection, and v4 dictionary hints. Recordings stop at the 30-second REST limit.

### Interface
- Redesigned Settings: a new Home section (readiness, shortcuts, recent agent runs), a Ctrl+K command palette, searchable and filterable History with simpler run details, and quieter card-based sections. Audio settings moved into Shortcuts. The default menu bar is hidden (Alt reveals it).
- Redesigned the runtime surfaces: Dictation and Agent Mode recording are distinguished by shape, glyph, and tint, and the waveform stops repainting while the microphone is silent. Agent cards share one header style.
- Long agent responses keep their newest text in view while streaming and on completion, unless you scroll up to read.
- Agent responses, History, and release notes now render full GitHub-flavored Markdown (loose and nested lists, tables, blockquotes, strikethrough, task lists). Images in model output render as links instead of loading remote URLs.
- Cleaned up the tray menu: transcript recovery first, then Microphone, Pause global shortcuts, and Settings; the version line now carries update status, and "Check for updates" only appears when a check can do something. Labels use sentence case.
- Failure cards size to their message instead of leaving an empty block, and the Home recent-runs list no longer overflows the window.
- Tool approvals show labeled arguments with the raw JSON collapsed, support Enter/Esc/A shortcuts, and offer **Always allow**, which saves an `alwaysAllow` policy for that tool and applies it to the rest of the run.

### Runtime Shell
- Removed the legacy Agent toast window, hidden audio window, and standalone recording-pill window. Agent status, approvals, and final responses now appear only as cards in the persistent runtime shell, and the shell owns recording presentation.
- Removed the local maintainer rollback switches (`SHUDDHALEKHAN_DISABLE_RUNTIME_SHELL`, `SHUDDHALEKHAN_DISABLE_AGENT_SHELL`, `SHUDDHALEKHAN_DISABLE_STREAMING`, `SHUDDHALEKHAN_DISABLE_DIRECT_UNICODE`) together with their legacy IPC channels, renderer routes, and fallback paths.
- Removed the deprecated `recordingActivationMode` config alias from the public config surface; existing installs still seed per-intent activation modes from it once during migration.

### Agent Mode
- Custom instructions: a free-text field in Agent settings adds your standing instructions to the agent's system prompt on every command, without breaking provider prompt caching.
- Agent Mode can use your ChatGPT Plus or Pro plan. Choose "ChatGPT plan" as the provider, continue with ChatGPT in your browser, and pick a model. No API key is needed, and your plan's usage limits apply.
- Added Skills settings to create, import, edit, enable, and remove local `skills/<name>/SKILL.md` workflows. Agent runs load relevant instructions and text references on demand while preserving MCP tool approvals.
- Added optional automatic memory for useful user preferences and facts, stored locally as `agent-memory.md`. Memory settings supports editing, deleting, and clearing saved facts. Learning uses one extra bounded request to the configured model after a successful Agent run; Dictation does not read or write memory.
- Agent runs now preserve stable prompt prefixes and tool ordering for provider caching, send OpenRouter cache markers and session routing, and record reported cache usage. OpenAI/Azure Settings offers a tested opt-in for supported cache breakpoints.
- Agent provider settings now distinguish OpenAI, Azure OpenAI v1, OpenRouter, and local/custom compatible endpoints, with explicit API, authentication, and reasoning choices. Existing profiles keep their URL and Chat Completions mode; newly selected OpenAI and Azure profiles recommend Responses.
- Agent Settings validates configuration and credential availability before recording, and offers a cancellable model test with separate streaming and harmless tool-round-trip results, SDK warnings, and actionable provider errors.
- Fixed provider-specific reasoning requests, Azure deployment handling, OpenRouter reasoning continuation, and IPv6/local authentication. Provider credentials are protected from redirects and raw error logs; remote HTTP requires an explicit opt-in.
- Agent runs now identify themselves to OpenCode Go with a stable `x-opencode-session` per run and a Shuddhalekhan `User-Agent`, so Console Go requests route correctly instead of failing with `MissingSessionID`.
- HTTP MCP servers can optionally name a pre-registered OAuth client (client ID, client-secret env var, scopes) in Settings. Servers whose authorization endpoints don't support dynamic client registration, such as Google's hosted MCP endpoints, can now complete browser sign-in and tool authorization; servers without this setting behave exactly as before.
- MCP server cards now keep their tool policy lists collapsed by default with a one-click expand, and the Add/Edit MCP server panel stays anchored at the top of the section, so servers with many tools no longer push the configuration fields out of view.
- "Reconnect / Test" on an MCP server card is now a single honest "Reconnect" that reconnects only that server over the running sidecar, instead of restarting the whole sidecar and resetting every server's connection.

### Settings
- Managed Local now offers an inference-thread slider, a restore-default button, and guidance on CPU use and speed. Changes apply to the next transcription without interrupting an active inference.
- Agent run history now reports load and copy failures in the UI instead of failing silently, keeps one status per run ("Running", "Empty Response"), and no longer renders the final response block as a light panel in dark mode.
- Settings surfaces share one visual vocabulary: consistent theme tokens for success and warning states, one disclosure pattern for advanced blocks, one select control in Shortcuts, less duplicated helper copy, a simpler device row in Audio, and visible feedback when an update check fails.

### Dictation Runtime
- On Windows, Dictation rechecks the foreground process immediately before paste, so switching applications during clipboard staging cancels delivery and preserves Last Transcript for recovery.
- Microphone capture now overlaps audio-context setup with device opening. The selected Managed Local model loads after app startup so the first Dictation can use it immediately once ready; an early recording shares the same in-progress load.
- Fresh installations now use Managed Local Batch Dictation with Toggle activation. Shuddhalekhan downloads, verifies, installs, and loads a recommended local speech model without Docker, Python, CUDA, or a separate speech server; existing installations keep their provider, mode, shortcut, activation, and recognition settings.
- First-run onboarding now guides model installation, a live default-microphone check, shortcut use, and one real Dictation. Setup completes only after the transcript is inserted into the original target application.
- Local speech recognition runs in a crash-isolated Electron utility process, restarts after a failure, and works offline after model installation. Model downloads resume, verify a pinned SHA-256 hash, reject unsafe archive entries, promote atomically, and can be deleted from Settings.
- Live Dictation (beta) now dispatches committed WhisperLiveKit text through ordered `KEYEVENTF_UNICODE` insertion into the exact original target window, with keyboard-release gating, whitespace projection, fail-closed target validation, and certainty-based recovery when Windows accepts zero, all, or only part of a delta.
- Fixed modifier-only recording shortcuts leaking a Windows-key release that could move focus before insertion. Recovery buttons now accept clicks without activating Shuddhalekhan, so Retry Paste checks and pastes into the app that still owns focus.
- WhisperLiveKit Live Dictation now shows committed and tentative text during recording. When live Unicode insertion cannot dispatch anything, stop still falls back once to a single exact-target clipboard paste of the complete transcript; streaming failures still fall back once to WhisperLiveKit batch transcription from the retained recording.
- Fixed Batch Dictation sessions getting stuck when microphone capture stops before startup completes, capture initialization fails, or an empty recording is produced; recovery errors now remain visible instead of being hidden by an older window timer.
- Batch Dictation now runs through one startup-warmed runtime shell for audio capture, recording, processing, and failure recovery; the shell holds no live microphone track while idle.
- Corrected Dictation is an opt-in finalize-once mode that makes one bounded, no-tools formatter call after recognition, with independent formatter settings, local/remote disclosure, processing consent, and complete raw-text fallback when formatting is unavailable or unsafe.
- Runtime events carry generation, session, sequence, and revision identity so crashes, cancellation, replacement, lock/suspend, and shutdown cannot replay stale audio or trigger late insertion.
- Successful Dictation remains silent. Failed insertion offers only certainty-safe exact-target Retry Paste and full-transcript copy actions through Last Transcript.
- Added explicit Batch, Live, and Corrected Dictation modes in persisted config. Existing installations normalize to Batch Dictation without changing provider, shortcuts, activation, MCP, or credential references.
- Transcription settings now show the selected Dictation mode and reject unsupported Live or Corrected combinations instead of silently switching behavior.
- Recording sessions and the recording pill can carry opaque session identity, monotonic sequence/revision metadata, provider capabilities, and typed terminal outcomes while preserving existing message meanings.

### Updates
- Update prompts now show a preview of the target version's release notes, with the complete notes available in Settings.
- Newly installed updates include the same version-scoped notes used by the GitHub Release, so the first release containing the viewer can show its changes after installation.
- GitHub Release notes and the copy bundled with the application are now generated from the merged pull requests between the previous release tag and the new tag, so each release shows only its own changes. Links in release notes open in the default browser.

### Developer Infrastructure
- Added an opt-in runtime performance marker stream, QPC-backed Windows collector script, pinned benchmark fixtures, and a summary harness for packaged regression baselines (#176).
- Fixed development builds reading a new empty settings directory after the monorepo move; keybindings, LLM settings, MCP servers, and secure credentials now use the same stable location as packaged builds.
- Reorganized the repository as a Bun monorepo with the Windows desktop application under `app/` and a React landing-page workspace under `web/`.
- Development startup now installs Electron's binary on first use, matching Electron 42+'s lazy-download lifecycle.

### Transcription Providers
- Added Managed Local as the consumer-facing default provider. Advanced local, cloud, NVIDIA NIM, WhisperLiveKit, and custom providers remain available in Transcription settings.
- WhisperLiveKit batch requests now fail with a recoverable timeout instead of waiting indefinitely when the service stops responding.
- Added WhisperLiveKit as an explicit self-hosted Batch Dictation provider with derived REST/health/WebSocket endpoints, optional secure bearer authentication, loopback/remote endpoint safety validation, and bounded health plus PCM handshake readiness checks.
- Added Google Cloud Speech-to-Text v2 synchronous recognition with secure service-account import, Advanced Application Default Credentials, model and location configuration, language mapping, and inline phrase hints.
- Google Cloud recordings now show a restrained final-ten-second warning and stop automatically at 55 seconds for safe synchronous submission in both recording activation modes.
- Added NVIDIA Speech NIM as a self-hosted OpenAI-compatible offline provider with free-form models, optional Bearer or custom-header authentication, deployment-specific capability controls, and unauthenticated connectivity checks.
- Added Microsoft Azure Speech as a first-class provider using the synchronous Fast Transcription API, secure key storage, locale mapping, and personal-dictionary phrase hints.
- Azure Speech accepts a resource endpoint or region, validates setup without cloud requests, disables unsupported translation, and clearly discloses that audio is sent to Microsoft Azure.
- Added OpenAI and Custom OpenAI-compatible batch transcription providers alongside local whisper.cpp.
- OpenAI Cloud and authenticated custom providers use only local validation; reachability checks are limited to local whisper.cpp and auth=none custom endpoints.
- Model names default to empty and never auto-fill; validation trims input, enforces length bounds, and rejects control characters while accepting punctuation and free-form slugs.
- Custom OpenAI-compatible provider (ID `custom-open-ai-compatible`) includes required free-form model in config, UI, and multipart requests.
- Translation routing uses `/audio/translations` for OpenAI API compatibility; translation support declared where supported.
- Custom header names validated as legal HTTP field-name tokens before use.
- Recording readiness validates endpoint, model, and credential before beginning; missing configuration shows a transcription-failed toast with Open Settings recovery.
- Removed `temperature` parameter from OpenAI-compatible multipart requests.
- Config migration preserves all inactive provider configs; legacy `whisperUrl` updates only the local provider without clobbering cloud settings.

### Credential Vault
- Added Windows DPAPI-backed secure storage for Agent Mode API keys, with saved, replace, and remove controls in Settings.
- Agent Mode now supports securely stored API keys alongside existing environment-variable credentials.
- Fixed stored Agent Mode credentials being misread as environment-variable credentials after settings were normalized or the app restarted.

### Agent Mode
- Agent Mode now shares the startup-warmed runtime shell with Dictation: live status, non-empty response streaming, tool approvals, completion, and failures present as one revision-safe quiet card at the bottom of the screen instead of a separate toast window.
- A new Agent command invalidates the previous run's presentation; Dictation recordings visually preempt a running Agent without cancelling it, and stale events never flash outdated cards.
- Tool approvals remain sequential and expire on schedule, activate only after deliberate clicks (denial feedback survives Dictation preemption), and continue to require a sidecar decision.
- Unexpected Agent runtime loss now shows one persistent dismissible failure; replacing a run, disabling Agent Mode, and shutting down stay silent.
- Agent Mode now keeps enabled MCP servers connected between voice commands. A run waits up to five seconds for pending connections, then continues with the available tools and reports how many servers are unavailable.
- Local stdio MCP servers now launch without a shell or console window, receive their declared environment variables plus a small non-secret OS baseline (PATH, system directories), keep bounded redacted diagnostics, and get five seconds to exit after stdin closes.
- The Agent sidecar and every ordinary child process now share a kill-on-close Windows Job Object. Disabling Agent Mode or quitting the app waits for graceful cleanup before Windows enforces process-tree termination.
- MCP connection status now comes from a complete revisioned snapshot owned by Electron main, so opening Settings after startup shows the current state instead of waiting for another status event.
- Re-enabling Agent Mode right after disabling it now starts the runtime immediately instead of being ignored while the previous shutdown was still winding down.
- Completed agent response toasts now remain visible until dismissed, giving users time to read longer final answers.
- Fixed Agent Mode runs being written to a different audit database than the History view after the monorepo move.
- Provider errors emitted through the AI SDK stream now show the underlying HTTP/provider failure instead of the generic “No output generated” message.

### Settings Redesign
- Added Low, Medium, and High reasoning-effort controls for Agent Mode models that support thinking.
- Grouped all six transcription providers into Local, Cloud, and Custom choices with concise descriptions and configuration-readiness feedback.
- Reorganized Settings into Dictation, Agent, and System groups, with Transcription as the initial destination.
- Added a darker content canvas, cohesive settings controls, accessible vertical navigation, and restrained status tags across MCP and History.
- Reworked Settings and Agent Mode presentation around a quieter shared shell, focused configuration panels, clearer runtime state, and more legible approval and response cards.
- Text fields now save on blur while toggles and selections save immediately; successful saves use a brief in-window notification and failures remain inline.
- Increased the default Settings window to 1040x720 while preserving the 820x560 minimum size.
- Made confirmation-dialog backdrops accessible as semantic controls for keyboard and assistive-technology users.

### Recording Controls
- Prewarmed the hidden recording-pill renderer at startup, removing the first-recording visual delay without delaying audio capture or global shortcut installation.
- Added persistent, independently configurable Dictation and Agent Mode shortcuts with per-intent Push to Talk or Toggle behavior; existing Ctrl+Win and Alt+Win chords remain the defaults.
- Added inline keyboard capture for letters, numbers, punctuation, function/navigation keys, ordinary modifier chords, and modifier-only combinations, including accessible cancellation, clear, conflict, and disruptive-binding confirmation states.
- Configured triggers now suppress their down, repeat, and release behavior while unrelated keys pass through; left/right modifiers normalize to shared Ctrl, Alt, Shift, and Win identities.
- Added a session-only Pause Global Shortcuts control to Settings and the tray. Pausing blocks only new sessions and resets when the app restarts.

### Website
- Redesigned the landing page with a coherent "Ink & Signal" design language: near-black ink canvas, Inter display typography, periwinkle/coral signal hues matching the real recording pill, scroll-reveal choreography via Motion, and an inline SVG logomark and favicon replacing the generic raster logo.

### Deferred Scope
- Progressive paste and provider SDK realtime integrations remain deferred to v2.

### Toolchain Modernization
- Upgraded to Electron 43, electron-builder 26, electron-vite 5, and Vite 7.
- Upgraded Tailwind CSS and `@tailwindcss/vite` to 4.3.2.
- Upgraded the monorepo to TypeScript 7.0.2 and replaced typescript-eslint with Oxlint, removing the legacy TypeScript compiler dependency.
- Kept `better-sqlite3` at 12.11.1 for Electron 43 native ABI compatibility; verified audit database creation, writes, queries, and reopening.
- Replaced the deprecated `externalizeDepsPlugin` with the supported `build.externalizeDeps` configuration in `electron.vite.config.ts`.
- Pinned the Node engine and CI/local development environments to Node 22.12.0 or newer, the minimum required by Electron 43, electron-vite 5, and Vite 7.
- Updated `better-sqlite3` to a version compatible with Electron 43's native ABI so the native dependency rebuild succeeds.

### Agent Mode MCP Registry
- Added a per-server HTTP redirect control in Settings. Redirects remain blocked by default and can be enabled only for individual trusted MCP servers that require them.
- Upgraded the Agent runtime to AI SDK 7, MCP client 2, and the OpenAI-compatible provider 3, including the stable streaming and step lifecycle APIs and secure redirect denial for HTTP MCP connections.
- Refactored the MCP server registry behind injectable client, OAuth redirect, and sidecar message ports, making connection lifecycle and hot-reload behavior testable without native subprocesses or network listeners.
- Added production adapters for AI SDK stdio/HTTP clients, OAuth redirect handling, and sidecar stdout protocol events.
- Expanded in-memory regression coverage for connection changes, failures, OAuth retry cleanup, namespaced tools, policy updates, and server-status reporting.
- MCP servers now connect and disconnect concurrently, reducing Agent Mode setup time when several servers are configured.

### Clipboard Transactions
- Refactored clipboard injection behind a serialized transaction manager and production adapters, keeping native dependencies outside the testable coordinator.
- Copying the last transcript now waits for any active clipboard transaction to finish before reporting completion.
- Added regression coverage ensuring the original clipboard is restored when native paste dispatch throws.

## v4.5.1

This patch release fixes recording pill regressions introduced during the 4.5.0 UX polish.

## What's Changed

### Recording Pill
- The recording pill now appears on the first hotkey press after app startup.
- Agent Mode push-to-talk now hides the pill when the hotkey is released.
- The elapsed timer now resets to 00:00 for each new recording.

---

## v4.5.0

This minor release brings a comprehensive UX and accessibility polish pass across the recording pill, Settings window, Agent Mode toasts, and tray.

## What's Changed

### Recording Pill
- A mode icon now appears inside the pill — a microphone for Dictation and a robot for Agent Mode — so you can tell which mode is active at a glance, not just by color.
- The pill now smoothly fades and scales in when recording starts and fades out when recording stops.
- An elapsed-time readout (mm:ss) is now visible inside the pill while you record.

### Settings
- The sidebar now shows an icon next to each section name for easier navigation.
- Switching between settings sections now has a subtle fade transition.
- A new first-run setup checklist appears in Settings to guide you through setting up the Whisper endpoint, selecting a microphone, and trying your first dictation. It dismisses once you're done.
- The Whisper endpoint field now validates that you've entered a proper URL and offers a "Test connection" button to check that the server is reachable.
- The save status badge now shows a clear error if a setting fails to save, instead of always claiming success.
- The History section now looks consistent with the rest of the Settings window.

### Agent Mode Toasts
- An animated thinking indicator (three pulsing dots) appears while the agent is processing before the first response text streams in.
- Completed, failed, cancelled, and configuration error toasts can now be dismissed manually and also auto-dismiss after a few seconds so they don't linger.
- Configuration error toasts now include an "Open Settings" button so you can jump straight to fixing the problem.
- The approval countdown timer turns red and pulses in the final 5 seconds to signal urgency.
- Approval toasts now show your server's display name instead of a technical identifier.

### Tray
- A "Check for Updates" action is now available directly from the tray menu, so you don't need to open Settings to check.

### Accessibility
- Recording mode is no longer indicated by color alone — icons ensure the mode is identifiable for colorblind users.
- Agent toast activity is now announced to screen readers via live regions.
- The app now respects the Windows reduced-motion preference: waveform animation, pulsing badges, and spinning icons pause or freeze when reduced motion is enabled.
- The agent run history list in Settings is now fully keyboard-navigable with arrow keys, Home, End, and Enter/Space to select.

### Safety
- Removing an MCP server and disabling Agent Mode while a run is active now ask for confirmation first, so you won't lose configuration or interrupt a run by accident.

---

## v4.4.1

This patch release improves the recording pill waveform so it is easier to see and actually reacts to the microphone.

## What's Changed

### Recording Pill Waveform
- Enlarged the waveform bars and made them fill more of the pill.
- The bars now scale with the live microphone level instead of playing a static left-to-right pulse.
- Added per-bar sine-wave motion for an organic, waveform-like feel.
- Clamped bar height so the waveform stays inside the pill bounds even on loud audio peaks.
- Added a subtle mode-colored glow (cool blue for dictation, warm red for Agent Mode).
- Slightly increased the pill window size to give the larger waveform room to breathe without clipping.

---

## v4.4.0

This minor release protects clipboard contents during automatic paste by capturing a bounded multi-format snapshot before dictation and restoring it afterward.

## What's Changed

### Clipboard Transactions
- Replaced the plain-text-only clipboard "sandwich" with a bounded multi-format snapshot that captures and restores plain text, HTML, RTF, PNG image data, and bookmarks where available.
- An originally empty clipboard is now restored with an explicit clear operation instead of being left populated with the transcript.
- Added a native wrapper around Windows `GetClipboardSequenceNumber()` so Shuddhalekhan can detect when another application or the user changes the clipboard after staging the transcript.
- If the clipboard sequence number changes before restoration, Shuddhalekhan leaves the current clipboard untouched and reports a structured `clipboard-conflict` result.
- A successful paste dispatch that detects a subsequent clipboard conflict now reports the `clipboard-conflict` result, while an earlier paste failure (`error`, `input-blocked`, or `target-changed`) is preserved instead of being overwritten.
- The sequence-number guard now treats `0` as a valid value rather than skipping conflict detection on the first dictation after app start.
- Unsupported or oversized clipboard formats are recorded as skipped diagnostics instead of crashing dictation; a configurable size limit keeps large images from being copied into app memory.
- Clipboard and transcript contents are never written to runtime logs or diagnostics.

---

## v4.3.2

This patch release makes successful dictations recoverable when automatic clipboard paste fails or is blocked.

## What's Changed

### Dictation Recovery
- Every non-empty successful transcription is now kept as an in-memory "last transcript" before any clipboard or synthetic input work begins.
- Text injection now returns a structured result that distinguishes full dispatch, partial/zero-event dispatch, clipboard conflicts, target changes, and unexpected errors.
- Native `SendInput` paste dispatch now reports the number of accepted input events and the relevant Win32 error code when dispatch is incomplete.
- Failed automatic paste shows a passive system notification instead of a modal transcription error, and the transcript remains recoverable from the tray.
- Added tray actions to **Paste Last Transcript** (through the same injection pipeline as normal dictation) and **Copy Last Transcript** (without sending synthetic keyboard input).
- Concurrent injection and retry operations are serialized through a central queue so clipboard staging, paste, and restoration cannot interleave.
- Transcript contents stay in memory only and are never written to logs, diagnostics, or release artifacts.

### Target-Aware Paste & Paste Strategies
- Captures privacy-safe foreground target metadata (window handle, process/thread IDs, window class, executable path, and timestamp) when dictation starts.
- Validates the current foreground target against the captured snapshot before any clipboard modification.
- Same window and same process → paste proceeds.
- Different window in the same process → paste proceeds and a privacy-safe transition diagnostic is logged.
- Different process, missing, or uninspectable target → returns a structured `target-changed` result and leaves the transcript recoverable.
- Shuddhalekhan never forcibly restores focus to the original target.
- Added configurable paste strategies: `ctrl-v`, `shift-insert`, and `ctrl-shift-v`, with per-application overrides keyed by executable file name.

---

## v4.3.1

This patch release improves Agent Mode sidecar architecture and run-event routing reliability.

## What's Changed

### Agent Mode Architecture
- Extracted reusable JSONL process management for sidecar workers.
- Made sidecar run IDs explicit and moved active-run filtering to the UI event router.
- Centralized discovered MCP tool merging and default policy injection in the config module.
- Expanded regression coverage for sidecar process, config, and routing behavior.

---

## v4.3.0

This minor release introduces an Agent Run Inspector & Audit Log Viewer, a Personal Dictionary for dictation, generic MCP OAuth support, multilingual Whisper controls, and agent toast refinements.

## What's Changed

### Agent Run Inspector & Audit Log Viewer
- Added a new **History** tab in Settings with a full audit log viewer for agent runs.
- Browse past agent runs with transcript, status, tool usage, and final response summaries.
- Drill into individual runs to see a detailed execution timeline with expandable JSON payloads.
- Live updates: agent runs update in real-time as execution progresses.
- Audit data is persisted in a local SQLite database via the `better-sqlite3` dependency.

### Dictation
- Added a **Personal Dictionary** to the Settings > Audio tab. Users can add specific names, technical terms, or acronyms to help Whisper spell them correctly.
- Added **multilingual Whisper controls**: spoken language selector and transcription mode (Transcribe / Translate) in Settings > Audio.
- Sends `language` and `translate` flags to Whisper-compatible endpoints.

### Agent Mode
- Removed hardcoded Gmail MCP preset in favor of **generic MCP-client OAuth** for HTTP MCP servers.
- MCP servers that advertise protected-resource authorization now open OAuth URLs in the system browser.
- Access tokens are stored per configured MCP server and retried after OAuth completes.
- Agent toast approval buttons now show loading states with instant feedback on approve/deny.
- Added a **Dismiss** button to completed agent toasts.
- Recording pill visual polish: smaller, tighter bars for a cleaner look.
- Agent status events, completions, failures, and cancellations now push live updates to the audit log.

### CI
- Release workflow now depends on CI success via `workflow_run`.

---

## v4.2.1

This patch release restores generic OAuth support for protected hosted MCP servers.

## What's Changed

### Agent Mode MCP OAuth
- Added generic MCP-client OAuth for HTTP MCP servers that advertise protected-resource authorization.
- Opens server-provided OAuth URLs in the system browser and stores access tokens per configured MCP server.
- Retries MCP discovery after OAuth completes so protected remote servers can discover tools immediately.
- Keeps Gmail presets removed; OAuth support is generic and server-driven.

---

## v4.2.0

This minor release adds multilingual Whisper controls for dictation and Agent Mode.

## What's Changed

### Multilingual Dictation
- Added Settings → Audio controls for spoken language and transcription mode.
- Sends the selected spoken language to Whisper-compatible endpoints.
- Sends whisper.cpp's explicit `translate=true|false` flag so Transcribe mode is not affected by server-level translation defaults.
- Clarified that Whisper translation mode translates speech to English.

---

## v4.1.1

This patch release focuses on internal architecture cleanup for the Electron main process, MCP configuration, and Settings UI. User-facing behavior is intended to remain unchanged.

## What's Changed

### Architecture Cleanup
- Centralized the recording lifecycle behind a `RecordingSession` module.
- Added shared window lifecycle, sidecar event routing, sidecar config restart policy, MCP config normalization, and text injection modules.
- Split MCP settings UI and settings IPC access into dedicated renderer modules.
- Expanded regression coverage for the new module seams.

## Update Note

No breaking changes. This release preserves existing configuration and workflows while improving maintainability and test coverage.

---

## v4.1.0

This release delivers a comprehensive UI/UX polish pass with a new cohesive color theme, cleaner settings window, and native-feeling agent toasts.

## What's Changed

### New Theme: Arctic Steel
- Replaced the jarring slate-grey + yellow + red palette with a cool, cohesive **Arctic Steel** theme.
- New primary color is a soft cyan (`hsl(195 65% 65%)`) — calm and distinctive.
- Destructive/agent states now use muted coral (`hsl(355 55% 60%)`) instead of harsh bright red.
- Success states use soft teal (`hsl(165 45% 55%)`).
- Warning states are warm amber (`hsl(35 70% 60%)`), clearly distinct from primary.
- Background shifted to deep blue-black (`hsl(215 16% 7%)`) for a refined, native dark feel.

### Settings Window Redesign
- Adopted a **floating panel / sheet** style inspired by Apple System Settings and Windows 11.
- Sidebar and content area now share the same background with a single subtle 1px separator.
- Eliminated all hardcoded hex colors (`#101214`, `#181b1e`, etc.) in favor of Tailwind theme tokens.
- Replaced arbitrary Tailwind values with standard tokens for consistency and scalability.
- Navigation simplified to minimal text-only rows with hover/active states.
- Layout standardized: flex rows for toggles, stacked label-above-input for text fields.
- MCP server cards and tool policy editor cleaned up.
- Shortcut display redesigned as **individual keycaps** with 3D gradient styling.
- Windows key now shows the **official Windows logo icon** instead of plain text.

### Agent Toast Redesign
- Removed CSS grid pattern overlays and all gradient backgrounds.
- Adopted a minimal, native-feeling **card aesthetic**: `bg-card`, `border-border`, subtle shadow.
- State communicated via a **small left accent border** color-coded by state:
  - Blue for agent thinking / streaming
  - Amber (thicker border + stronger shadow) for approval
  - Red for failure / cancelled
  - Green for completed
- Typography standardized to theme tokens.

### Architecture Cleanup
- Removed the hidden `MainWindow` that was never shown. The tray menu and settings window are now the only persistent user-facing surfaces.
- Added `@svgl` registry support for high-quality SVG icon components.

## Update Note

No breaking changes. All existing configuration and behavior remain identical — only visual presentation has changed.

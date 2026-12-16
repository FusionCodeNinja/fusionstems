# How FusionStems was built

FusionStems went from an idea to version 1.4.1 in one day, 10 December 2026. This is the honest
account of how: what was asked for, what was built, what broke, and what is still not proven.

It was built by one person and an AI working as a pair. The founder of LinderFusion Tech decided
what the app should be and judged every result. [Claude Code](https://claude.com/claude-code) wrote the
code, ran the tests and reported back. Every version below started with a plain-English request.

## The starting point

The idea was picked from a list of app ideas the evening before:

> Split any song into vocals, drums, bass and everything else. I really like this, let's build it.

Two earlier apps from the same pair were already there to borrow from: Fusion Music Pro (the window,
the single-exe trick, the look editor) and FusionDJ Pro (tempo and key analysis).

## The first decision: no Python on the user's PC

The best open source splitter is Demucs, from Meta. It is a Python program built on PyTorch, and a
PyTorch install is several gigabytes. Shipping that to someone who just wants a karaoke track was not
an option.

So the network was taken out of Python:

1. `model/export.py` loads the official `htdemucs` checkpoint and exports only the neural network to ONNX.
2. Everything around the network was rewritten in Rust in `app/src/engine.rs`: the STFT before it, the
   inverse STFT after it, and the 7.8 second overlapping segments that Demucs cuts a song into and
   blends back together.
3. ONNX Runtime runs the network. It is a DLL beside the exe.

The STFT had to stay outside the exported model because ONNX has no complex numbers.

**Proof it is the same thing.** `model/ref.py` runs the original PyTorch Demucs on a clip.
`model/compare.py` compares the Rust engine's output with it, sample by sample. On a 21 second clip:
drums matched at 89 dB, bass 83 dB, other 83 dB, vocals 63 dB. That is far below anything a person
could hear.

Two things went wrong on the way:

- The export failed until PyTorch's fast path for attention layers was switched off
  (`torch.backends.mha.set_fastpath_enabled(False)`).
- ONNX Runtime's memory arena pushed a short clip past 2.8 GB and the build machine killed it. With the
  arena off the peak is 2.6 GB, which is simply what the model needs. That is why the app asks for 8 GB.

## The stack, and why

| Choice | Why |
|---|---|
| **Rust** for the program | One small exe, no runtime to install, and the engine maths is fast. |
| **Demucs through ONNX Runtime** | The original model's quality without shipping Python. |
| **WebView2** for the window (`wry` and `tao`) | Windows already has it. The interface is plain HTML, CSS and JavaScript. |
| **No JavaScript framework** | A few thousand lines. A framework would have been more code than the app. |
| **Web Audio** for the mixer, Mashup and Remix | Parts play in step, and the same graph can be rendered offline to a file. |
| **FFmpeg** beside the exe | It reads and writes every format, and does the pitch-safe time stretch. |
| **Cross-compiled from Linux** | Built on a Linux box with `mingw-w64`, tested on a real Windows machine. |

The DirectML build of ONNX Runtime stopped at version 1.24.4, so the `ort` crate is pinned to the
release that still works with it.

## Version by version

### 1.0: split a song, play the parts

Drop songs in, get the parts out, and a mixer to mute and solo them. Four parts or six.

The Linux tests ran the real model on a 9 second clip and checked the arithmetic: the parts add back up
to the song, and the Instrumental is the song less the vocals. On Windows, 41 checks drove the real exe.

One filter was removed before release. A limiter in Save this mix shifted the audio, so a saved mix no
longer matched the faders. Mixes became plain sums.

### 1.1: make it feature rich

> Make it feature rich like Fusion Music. Change the colours. As many options as you can think of.

Quality modes, a choice of which parts to save, ready-made mixes, bit depths, naming, tempo and key,
left/right, loop, practice speed, level meters, keyboard shortcuts, and 21 looks.

Half way through came a second request:

> Can it do mashups? Vocals from one song over the beat of another. If the tempos differ, move each
> one to meet in the middle.

The first Mashup was a dialog. It worked out a shared tempo (the geometric mean, so both songs move by
the same share), a delay so the bar lines coincide, and an optional key move. It was proven with click
tracks at 120 and 130 BPM: both ticked at 125, beats within 15 ms.

A real bug was caught by the interface test: a job's list of what to save had the same name as its list
of finished files, and one overwrote the other.

### 1.2: one app, not two

> I want Ableton-like features and AI-like help to turn a song into an electro or trance track, with
> guidance on what works.

The first proposal was to do this in FusionBeat Studio, the pair's beat maker, with a Send button.
The answer was no: one app. So FusionBeat's sound engine (drum synthesis, synths, pattern writers,
mixer, offline render) was copied into FusionStems unchanged, as the `fb-*.js` files, and a Remix
screen was built on top.

The Remix keeps the real vocals, cut on the song's bars and stretched to the style's tempo. Everything
else is new and written in the song's key. A set of rules watches the arrangement and says what usually
does not work: a drop with no bass, the song's own drums fighting the new ones, a tempo too far from
the song's.

It was said plainly then and it is said in the app: this is rules, not generative audio.

**Found on the way:** FFmpeg's time stretch swallows its first 1,024 samples, so stretched audio comes
out about 23 ms early. That is enough to hear as a flam against a beat. A correction went into both the
Remix and the Mashup.

### 1.3: two reviewers

> Have two other agents review all the code, discuss it, and build what they find.

One reviewer read the engine, one the product. Each answered the other. They agreed the Mashup should
stop rendering previews through FFmpeg: fit each part once, play it live in the window, and save by
rendering the same audio graph offline so the file matches what was heard.

The Mashup became a full-screen timeline with waveform pieces you drag. They found three bugs. Two were
fixed in this version (a loud mashup clipped, and the Remix's Key box did not move the vocals). The
rest went on a list.

### 1.4: everything on the list

> Are we planning to get the Not Done items fixed? Let's get everything done on this app. I need it
> to be perfect.

Fade handles, Set bar 1, a right-click menu, an overview strip, editable Remix sections, a song strip
for picking the hook by hand, lead-ins and tails so words are not cut on the bar line.

The biggest piece was the tempo follower. Until then the app assumed a song keeps one tempo. Now it
follows the beat in 8 second stretches and fits a line through it. Getting that right took three fixes:
a section with off-beat hits was read as a half-beat jump, short clips tilted the fit on noise alone,
and a song swinging 1% either side of 120 BPM was read as 119. After them: 127.96 BPM found within
0.004 BPM over four minutes.

Three more requests arrived mid-build and went in: Record, New beat, and Hiss and Louder.

Then a real recording, a 3 minute song with singing, went through all of it. Split in 166 seconds.
First word flagged at 25.95 seconds, where the vocals part goes from silence to sound. Thirty sung
phrases found. The saved mashup peaked at -0.35 dB and was not clipped.

### 1.4.1: "it crashes every time"

> Going from Mashup to Remix crashes the app every time.

It was reproduced on the test machine. The process had not crashed. Both screens were open at once,
and two CSS rules, each written to hide the rest of the window while its screen was up, hid each other.
The window went blank and looked dead.

The fix made each screen close the other first. The review that followed found more of the same kind:
a song finishing its split would open the mixer under the Remix, and Stop could act as Play while a
remix was rebuilding. A new test suite switches between the three screens in every order, 30 round
trips, while playing, and half way through loading.

One safety net was added as well. If the page process ever does die, the window reloads itself and
says so.

## How it was tested

The app was never tested in a browser. Every check drove the real exe on a Windows Server 2022 machine
through the WebView2 debugging port, from a fresh profile each time.

| Suite | Checks | What it covers |
|---|---|---|
| Switching | 32 | Mixer, Mashup and Remix in every order, fast flips, a killed page process |
| Mashup | 93 | Drag, snap, trim, split, fades, phrases, guide fixes, the saved file |
| Mixer and settings | 104 | Splitting, files on disk, mute and solo, loop, record, new beat, looks |
| Drag and drop, engine | 12 | Real file drops, Windows output against the Linux engine, graphics card fallback |
| Remix | 69 | Styles, guide, every warning and its fix, notes in key, the saved file |

The Mashup tests use two made-up songs with exact tempos, bar lines and a first word at a known time,
so the timeline can be checked to the millisecond. `app/tests/make_seed.py` writes them.

## What is still not proven

- **Graphics card mode** has never run on a real graphics card.
- **Nobody has listened** to a result on the test machine. It has no sound card. Timing, level and pitch were measured.
- **Songs that drift** are detected, and vocals can be re-timed phrase by phrase. The beat itself is not straightened.
- **Most checks used short generated clips.** One real song went through the whole app.
- **New beat replaces drums only.** A new bass line would need the song's chords, which the app does not find.

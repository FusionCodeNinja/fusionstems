# Changelog

Versions 1.0 to 1.4.1 were built and released on 10 December 2026. 1.5.0 followed on 27 December.

## 1.5.0

- **Songs that fit:** a key wheel of every split song, in the top bar and inside the Mashup. Pick a song, choose "Use its vocals" or "Use its beat", and get the songs that go with it, best first, by key, tempo and energy, with the reason for each. Songs that fit once the vocals move a semitone or two are found as well. "Make this mashup" opens the Mashup with that pair and the key move already set.
- **Key advice that knows the wheel:** neighbouring and relative keys are left alone, and when keys clash the guide offers the smallest move that fixes it.
- **Cue points in the Mashup:** where the drums come in, the bass comes in, the vocals start, a breakdown, the drop after it and the outro, read from what is on the timeline. Numbered buttons and markers on the bar numbers; click one or press 1 to 8 to jump.
- **Land it on the drop:** when the beat has a breakdown, the guide offers to put the first word on the bar the beat comes back in. The right-click menu on a vocal piece does the same.
- **Cue points in the mixer:** a "Jump to" row with the same places and their times.
- A song's energy, 1 to 10, is kept and shown beside its tempo and key.

## 1.4.1

A stability release.

- **Fixed:** pressing Remix while the Mashup was open (or the other way round) left the window blank, as if the app had crashed. Each now puts the other away first, even if it is still loading or playing.
- **Fixed:** a song that finishes splitting while the Mashup or Remix is open no longer opens its mixer underneath. It waits in the list.
- **Fixed:** Stop pressed while a remix was still rebuilding could act as Play.
- The Remix lets go of the pieces of the song it was holding when you leave.
- If the window ever does stop working, it loads itself again and says so. Songs and saved files are not affected.
- One fault inside the program no longer breaks every command after it.

## 1.4.0

- **Record:** press Record in the mixer and every mute, solo, volume and left/right move goes into an MP3 as you play.
- **New beat:** swap the song's drums for a new beat in seven styles, on the song's own bar lines. Save the result as an MP3.
- **Hiss and Louder:** take steady background hiss off, and add up to 12 dB with a limiter, on every file saved from the mixer.
- **Mashup:** fade handles on every piece, Set bar 1 for when the bar lines are wrong, a right-click menu, an overview strip, and a suggestion when another song on the list would suit the vocals better.
- **Mashup:** songs whose tempo is not steady are pointed out, with one click to cut the vocals into phrases and keep each phrase on the beat.
- **Remix:** drawn to scale with bar numbers and a moving playhead. Sections can be edited, copied, moved, added and removed. A song strip lets you drag the Hook and Verse to the bars you want.
- **Remix:** words that start before the bar line or ring past it are kept, with a lead-in and a tail.
- **Tempo** is now followed through the whole song, so bar lines stay on the beat to the end.
- Save errors say the real cause: disk full, folder not writable, file open elsewhere, file moved or damaged.
- A mix that is louder than a file can hold is turned down as a whole by just enough, and the app says by how much.

## 1.3.0

- **Mashup is now a full-screen timeline.** Vocals on the top lane, each part of the beat on its own lane, all as waveforms. Drag, trim, split, duplicate, undo and redo.
- The first sung word gets a flag, and that is the point that snaps to the bars.
- Parts are fitted to the shared tempo once and then play live. No more waiting for a preview.
- Split the vocals into phrases.
- A guide with one-click fixes: first word onto a bar, key move, tempo, turn the beat down under the vocals.
- **Fixed:** a loud mashup clipped. It is now eased under the ceiling.
- **Fixed:** changing the Key in the Remix did not move the song's own vocals.

## 1.2.0

- **Remix:** rebuild a split song as a club track in seven styles. The vocals are the real audio, fitted to the tempo. The drums, bass, chords, lead, pad, risers and hits are new and written in the song's key.
- A Guide that says what it found, Suggestions with a button that fixes each one, and New ideas for a different pattern.
- **Fixed:** stretched audio came out about 23 ms early. Mashups and remixes now line up within 12 ms.

## 1.1.0

- **Quality:** Fast, Normal and Best.
- **What to save:** choose the parts, plus ready-made mixes (Instrumental, No drums, No bass) and presets (Karaoke, Drummer, Bassist).
- WAV at 16, 24 or 32-bit, FLAC at 16 or 24-bit, MP3 at 192, 256 or 320 kbps.
- **Tempo and key** for every song, written into MP3 and FLAC tags.
- **Mixer:** left/right per part, master volume, practice speed, loop, level meters, keyboard shortcuts.
- **Save this mix** with a new speed (pitch kept), a new key (speed kept), or only the loop.
- **Mashup:** the vocals of one song over the beat of another, with the tempos meeting in the middle.
- 21 looks, with every colour changeable.
- Search, Stop all, Clear finished, Split again.

## 1.0.0

- Split a song into 4 parts (vocals, drums, bass, other) or 6 parts (adds guitar and piano).
- Drop songs or folders on the window. A queue, one song at a time.
- A mixer for the finished song: mute, solo, volume, waveforms, one-click mixes, Save this mix.
- WAV, FLAC or MP3 out.
- Processor or graphics card (the graphics card mode is untested).

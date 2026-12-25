import { ACCENTS, accent, boost, captions, chatOver, ding, soundVolume, sounds, theater } from "./prefs.ts";
import { THEMES, theme } from "./ui.tsx";

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Choices that only change this browser. */
export function MySettings() {
	return (
		<div class="stack">
			<p class="dim">These only change things for you, on this device.</p>
			<h3>Look</h3>
			<div class="seg" role="group" aria-label="Theme">
				{THEMES.map(t => (
					<button key={t} aria-pressed={theme.value === t} class={theme.value === t ? "on" : ""} onClick={() => (theme.value = t)}>
						{cap(t)}
					</button>
				))}
			</div>
			<div class="row wrap" role="group" aria-label="Color">
				{Object.entries(ACCENTS).map(([name, color]) => (
					<button
						key={name}
						class={`swatch${accent.value === name ? " picked" : ""}`}
						style={{ background: color || "#7c5cff" }}
						title={cap(name)}
						aria-label={cap(name)}
						aria-pressed={accent.value === name}
						onClick={() => (accent.value = name)}
					/>
				))}
			</div>
			<label class="check wide-only">
				<input type="checkbox" checked={theater.value} onChange={e => (theater.value = e.currentTarget.checked)} /> Theater view: a larger video, with the panel below it
			</label>
			<h3>Chat</h3>
			<label class="check">
				<input type="checkbox" checked={chatOver.value} onChange={e => (chatOver.value = e.currentTarget.checked)} /> Show new messages over the video
			</label>
			<label class="check">
				<input
					type="checkbox"
					checked={sounds.value}
					onChange={e => {
						sounds.value = e.currentTarget.checked;
						ding();
					}}
				/>{" "}
				Play a sound for new messages
			</label>
			{sounds.value && (
				<label class="row">
					<span class="grow">Sound volume</span>
					<input
						type="range"
						min={0.05}
						max={1}
						step={0.05}
						value={soundVolume.value}
						style={{ "--p": `${soundVolume.value * 100}%` }}
						onInput={e => (soundVolume.value = Number(e.currentTarget.value))}
						onChange={() => ding()}
					/>
				</label>
			)}
			<h3>Video</h3>
			<label class="row">
				<span class="grow">Louder video · {Math.round(boost.value * 100)}%</span>
				<input
					type="range"
					aria-label="Louder video"
					min={1}
					max={3}
					step={0.1}
					value={boost.value}
					style={{ "--p": `${(boost.value - 1) * 50}%` }}
					onInput={e => (boost.value = Number(e.currentTarget.value))}
				/>
			</label>
			<small>For films with quiet sound. Works for uploads and streams, not for YouTube or Vimeo.</small>
			<label class="check">
				<input type="checkbox" checked={captions.value} onChange={e => (captions.value = e.currentTarget.checked)} /> YouTube captions, when the video has them
			</label>
			<details>
				<summary>Keyboard shortcuts</summary>
				<ul class="list keys">
					{[
						["Space or K", "Play or pause"],
						["← →", "5 seconds back or forward"],
						["J L", "10 seconds back or forward"],
						["Home End", "Go to the start or the end"],
						["↑ ↓", "Volume"],
						["M", "Mute"],
						["F", "Full screen"],
						["T", "Write a message"],
						["V", "Hold to talk, in a call with push to talk"],
					].map(([k, what]) => (
						<li key={k} class="row">
							<kbd>{k}</kbd> {what}
						</li>
					))}
				</ul>
			</details>
		</div>
	);
}

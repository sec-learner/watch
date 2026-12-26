import { useRef, useState } from "preact/hooks";
import { EMOJI, emojiIn, MAX_REACTIONS } from "../../shared/protocol.ts";
import { myReactions, reactions } from "./prefs.ts";
import { can, send } from "./store.ts";
import { IconButton } from "./ui.tsx";

/** The emoji under the video. Everyone picks their own. */
export function Reactions() {
	const box = useRef<HTMLDialogElement>(null);
	const [typed, setTyped] = useState("");
	const mine = myReactions.value;
	const keep = (list: string[]) => (reactions.value = list.join(" "));
	const toggle = (e: string) => {
		if (!mine.includes(e)) mine.length < MAX_REACTIONS && keep([...mine, e]);
		else if (mine.length > 1) keep(mine.filter(x => x !== e));
	};
	const found = emojiIn(typed).filter(e => !mine.includes(e));
	return (
		<>
			{mine.map(e => (
				<button key={e} class="emoji" aria-label={`React ${e}`} disabled={!can("chat")} onClick={() => send({ t: "react", emoji: e })}>
					{e}
				</button>
			))}
			<IconButton icon="tune" label="Choose your emoji" onClick={() => box.current?.showModal()} />
			<dialog ref={box} class="stack picker" aria-label="Choose your emoji" onClick={e => e.target === box.current && box.current?.close()}>
				<h3>Your emoji</h3>
				<small>Up to {MAX_REACTIONS}. Tap one to take it away. Only you see this choice, everyone sees what you send.</small>
				<div class="row wrap" role="group" aria-label="Yours">
					{mine.map(e => (
						<button key={e} class="emoji" aria-label={`Remove ${e}`} disabled={mine.length === 1} onClick={() => toggle(e)}>
							{e}
						</button>
					))}
				</div>
				<div class="emojis" role="group" aria-label="More">
					{EMOJI.map(e => (
						<button key={e} class={mine.includes(e) ? "emoji on" : "emoji"} aria-label={`Pick ${e}`} aria-pressed={mine.includes(e)} disabled={!mine.includes(e) && mine.length >= MAX_REACTIONS} onClick={() => toggle(e)}>
							{e}
						</button>
					))}
				</div>
				<form
					class="row"
					onSubmit={e => {
						e.preventDefault();
						keep([...mine, ...found].slice(0, MAX_REACTIONS));
						setTyped("");
					}}
				>
					<input class="grow" aria-label="Another emoji" placeholder="Or type another emoji" value={typed} onInput={e => setTyped(e.currentTarget.value)} />
					<button disabled={!found.length || mine.length >= MAX_REACTIONS}>Add</button>
				</form>
				<div class="row">
					<button onClick={() => (reactions.value = "")}>Back to the usual ones</button>
					<span class="grow" />
					<button class="primary" onClick={() => box.current?.close()}>
						Done
					</button>
				</div>
			</dialog>
		</>
	);
}

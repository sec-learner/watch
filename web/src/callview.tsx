import { useEffect, useRef } from "preact/hooks";
import * as call from "./call.ts";
import { can, cid, members } from "./store.ts";
import { signal } from "@preact/signals";
import { Icon, IconButton } from "./ui.tsx";

const settings = signal(false);

/** Held with the mouse, a finger, or the V key anywhere on the page. */
function TalkButton() {
	const on = call.mine.value.mic;
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			if (e.code !== "KeyV" || e.ctrlKey || e.metaKey || e.altKey) return;
			if (e.type === "keydown" && (e.repeat || (e.target as Element).closest("input:not([type=range]), textarea, select"))) return;
			call.talk(e.type === "keydown");
		};
		const stop = () => call.talk(false);
		addEventListener("keydown", key);
		addEventListener("keyup", key);
		addEventListener("blur", stop);
		return () => {
			removeEventListener("keydown", key);
			removeEventListener("keyup", key);
			removeEventListener("blur", stop);
			stop();
		};
	}, []);
	return (
		<button
			class={`row talk${on ? " on" : ""}`}
			title="Hold this button or the V key while you speak"
			onPointerDown={e => {
				e.currentTarget.setPointerCapture(e.pointerId);
				call.talk(true);
			}}
			onPointerUp={() => call.talk(false)}
			onPointerCancel={() => call.talk(false)}
			onContextMenu={e => e.preventDefault()}
		>
			<Icon name={on ? "mic" : "micOff"} /> {on ? "Talking" : "Hold to talk"}
		</button>
	);
}

function CallSettings() {
	const others = members.value.filter(m => m.call && m.cid !== cid.value);
	return (
		<div class="panel stack callset">
			<label class="check">
				<input type="checkbox" checked={call.duck.value} onChange={e => (call.duck.value = e.currentTarget.checked)} /> Lower the video when someone talks
			</label>
			<label class="check">
				<input type="checkbox" checked={call.pushToTalk.value} onChange={e => call.setPushToTalk(e.currentTarget.checked)} /> Push to talk (hold the button or V)
			</label>
			{others.map(m => {
				const v = call.volumes.value[m.uid] ?? 1;
				return (
					<label key={m.cid} class="row">
						<span class="clip who-vol">{m.name}</span>
						<input
							class="grow"
							type="range"
							min={0}
							max={2}
							step={0.05}
							value={v}
							aria-label={`Volume of ${m.name}`}
							style={{ "--p": `${v * 50}%` }}
							onInput={e => (call.volumes.value = { ...call.volumes.value, [m.uid]: Number(e.currentTarget.value) })}
						/>
						<small class="pct">{Math.round(v * 100)}%</small>
					</label>
				);
			})}
			{!others.length && <p class="dim">The volume of each person appears here once they join the call.</p>}
		</div>
	);
}

export function CallBar() {
	const n = members.value.filter(m => m.call).length;
	const { mic, cam, screen } = call.mine.value;
	if (call.active.value !== "yes")
		return (
			<button class="row call" disabled={call.active.value === "joining" || !can("call")} onClick={call.join}>
				<Icon name="phone" /> {call.active.value === "joining" ? "Connecting…" : n ? `Join call · ${n}` : "Start call"}
			</button>
		);
	return (
		<div class="row">
			{call.pushToTalk.value ? (
				<TalkButton />
			) : (
				<IconButton icon={mic ? "mic" : "micOff"} label={mic ? "Mute microphone" : "Unmute microphone"} on={mic} onClick={call.toggleMic} />
			)}
			<IconButton icon={cam ? "cam" : "camOff"} label={cam ? "Turn camera off" : "Turn camera on"} on={cam} onClick={call.toggleCam} />
			{call.canShare && <IconButton icon="screen" label={screen ? "Stop sharing" : "Share your screen"} on={screen} onClick={call.toggleScreen} />}
			<IconButton icon="tune" label="Call settings" on={settings.value} onClick={() => (settings.value = !settings.value)} />
			<button class="row danger" onClick={call.hangUp}>
				<Icon name="phone" /> Leave
			</button>
		</div>
	);
}

function Video(p: { stream: MediaStream; muted?: boolean; volume: number; hidden?: boolean; mirror?: boolean; fit?: boolean }) {
	const ref = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		const v = ref.current!;
		v.srcObject = p.stream;
		v.play().catch(() => {});
	}, [p.stream]);
	const loud = call.boosted(p.volume);
	useEffect(() => {
		ref.current!.volume = Math.min(1, p.volume);
	}, [p.volume]);
	return <video ref={ref} autoplay playsInline muted={p.muted || loud} class={`${p.hidden ? "off" : ""}${p.mirror ? " mirror" : ""}${p.fit ? " fit" : ""}`} />;
}

export function CallTiles() {
	if (call.active.value !== "yes") return null;
	return (
		<>
			{settings.value && <CallSettings />}
			<div class="tiles">
				{members.value
					.filter(m => m.call)
					.map(m => {
						const own = m.cid === cid.value;
						const c = own ? call.mine.value : m.call!;
						const stream = own ? call.localVideo.value : call.remote.value[m.cid];
						const state = call.states.value[m.cid];
						return (
							<div
								key={m.cid}
								class={`tile${call.speaking.value[m.cid] && c.mic ? " talking" : ""}${c.screen ? " wide" : ""}`}
								onDblClick={e => c.screen && e.currentTarget.requestFullscreen?.()}
							>
								{/* Stays mounted while the camera is off, because it also plays the voice. */}
								{stream && <Video stream={stream} muted={own} volume={own ? 1 : call.volumeOf(m.cid)} hidden={!c.cam && !c.screen} mirror={own && c.cam} fit={c.screen} />}
								{!c.cam && !c.screen && <span class="initial">{m.name[0]?.toUpperCase()}</span>}
								<span class="label">
									{!c.mic && <Icon name="micOff" />}
									{own ? "You" : m.name}
									{!own && state !== "connected" && (state === "failed" ? " · no connection" : " · connecting")}
								</span>
							</div>
						);
					})}
			</div>
		</>
	);
}

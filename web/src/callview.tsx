import { useEffect, useRef } from "preact/hooks";
import * as call from "./call.ts";
import { can, cid, members } from "./store.ts";
import { Icon, IconButton } from "./ui.tsx";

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
			<IconButton icon={mic ? "mic" : "micOff"} label={mic ? "Mute microphone" : "Unmute microphone"} on={mic} onClick={call.toggleMic} />
			<IconButton icon={cam ? "cam" : "camOff"} label={cam ? "Turn camera off" : "Turn camera on"} on={cam} onClick={call.toggleCam} />
			{call.canShare && <IconButton icon="screen" label={screen ? "Stop sharing" : "Share your screen"} on={screen} onClick={call.toggleScreen} />}
			<button class="row danger" onClick={call.hangUp}>
				<Icon name="phone" /> Leave
			</button>
		</div>
	);
}

function Video(p: { stream: MediaStream; muted?: boolean; hidden?: boolean; mirror?: boolean; fit?: boolean }) {
	const ref = useRef<HTMLVideoElement>(null);
	useEffect(() => {
		const v = ref.current!;
		v.srcObject = p.stream;
		v.play().catch(() => {});
	}, [p.stream]);
	return <video ref={ref} autoplay playsInline muted={p.muted} class={`${p.hidden ? "off" : ""}${p.mirror ? " mirror" : ""}${p.fit ? " fit" : ""}`} />;
}

export function CallTiles() {
	if (call.active.value !== "yes") return null;
	return (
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
							{stream && <Video stream={stream} muted={own} hidden={!c.cam && !c.screen} mirror={own && c.cam} fit={c.screen} />}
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
	);
}

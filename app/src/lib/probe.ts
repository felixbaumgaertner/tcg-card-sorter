// Asks the browser what it offers for the sorter: camera sizes and controls, the graphics chip,
// and the ways to reach the board. Everything is collected as plain lines of text, so a
// screenshot or a copy of the page says it all.

export interface ProbeLine {
	group: string;
	name: string;
	value: string;
	/** true = there, false = missing, null = just a fact. */
	ok: boolean | null;
}

type Out = (group: string, name: string, value: string, ok?: boolean | null) => void;

const SIZES: [number, number][] = [
	[3840, 2160],
	[4032, 3024],
	[2560, 1440],
	[1920, 1440],
	[1920, 1080],
	[1280, 720]
];

const show = (v: unknown): string => {
	if (v === undefined) return 'not offered';
	if (Array.isArray(v)) return v.join(', ') || 'none';
	if (typeof v === 'object' && v !== null) {
		const o = v as Record<string, unknown>;
		if ('min' in o && 'max' in o) return `${o.min} to ${o.max}${o.step ? `, step ${o.step}` : ''}`;
		return JSON.stringify(v);
	}
	return String(v);
};

/** Things that need no permission. */
export async function probeBrowser(out: Out): Promise<void> {
	const nav = navigator as Navigator & Record<string, any>;
	out('Browser', 'User agent', nav.userAgent, null);
	out('Browser', 'Secure page (https or localhost)', String(window.isSecureContext), window.isSecureContext);
	out('Browser', 'Screen', `${screen.width}×${screen.height}, pixel ratio ${window.devicePixelRatio}`, null);
	out('Browser', 'Processor cores', show(nav.hardwareConcurrency), null);
	out('Browser', 'Memory (GB, rounded by the browser)', show(nav.deviceMemory), null);
	out('Browser', 'Keep the screen on (Wake Lock)', 'wakeLock' in nav ? 'yes' : 'no', 'wakeLock' in nav);

	// Graphics chip for the text reader.
	if ('gpu' in nav) {
		try {
			const adapter = await nav.gpu.requestAdapter();
			if (adapter) {
				const info = adapter.info ?? {};
				out('Text reader', 'WebGPU', `yes: ${[info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') || 'adapter found'}`, true);
				out('Text reader', 'WebGPU largest texture', show(adapter.limits?.maxTextureDimension2D), null);
			} else out('Text reader', 'WebGPU', 'offered, but no adapter', false);
		} catch (e) {
			out('Text reader', 'WebGPU', `error: ${e instanceof Error ? e.message : e}`, false);
		}
	} else out('Text reader', 'WebGPU', 'no (the reader falls back to the processor, about ten times slower)', false);
	out('Text reader', 'WebAssembly threads', typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated ? 'yes' : 'no (page not cross-origin isolated)', null);
	out('Text reader', "Browser's own text detector", 'TextDetector' in window ? 'yes' : 'no', null);

	// Ways to the board.
	if ('bluetooth' in nav) {
		let there = 'unknown';
		try {
			there = String(await nav.bluetooth.getAvailability());
		} catch {
			/* older browsers */
		}
		out('Link to the machine', 'Web Bluetooth', `yes (adapter on: ${there})`, true);
	} else out('Link to the machine', 'Web Bluetooth', 'no', false);
	out('Link to the machine', 'Web Serial (USB cable)', 'serial' in nav ? 'yes' : 'no', 'serial' in nav);
	out('Link to the machine', 'WebUSB', 'usb' in nav ? 'yes' : 'no', 'usb' in nav);
	out('Link to the machine', 'WebSocket', 'WebSocket' in window ? 'yes' : 'no', 'WebSocket' in window);
}

/** The cameras. Asks for the camera permission. */
export async function probeCameras(out: Out): Promise<void> {
	if (!navigator.mediaDevices?.getUserMedia) {
		out('Camera', 'Camera access', 'not offered (needs https or localhost)', false);
		return;
	}
	// One open asks for the permission; after it the cameras have names.
	let first: MediaStream;
	try {
		first = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
	} catch (e) {
		out('Camera', 'Camera access', `refused: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`, false);
		return;
	}
	const defaultId = first.getVideoTracks()[0].getSettings().deviceId;
	first.getTracks().forEach((t) => t.stop());
	const cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
	out('Camera', 'Cameras', String(cameras.length), cameras.length > 0);

	for (const [i, cam] of cameras.entries()) {
		const group = `Camera ${i + 1}: ${cam.label || 'no name'}${cam.deviceId === defaultId ? ' (the one "back camera" gives)' : ''}`;
		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({
				audio: false,
				video: { deviceId: { exact: cam.deviceId }, width: { ideal: 3840 }, height: { ideal: 2160 } }
			});
		} catch (e) {
			out(group, 'Open', `failed: ${e instanceof Error ? e.name : e}`, false);
			continue;
		}
		const track = stream.getVideoTracks()[0];
		const caps = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
		const now = track.getSettings() as Record<string, unknown>;
		out(group, 'Faces', show(caps.facingMode ?? now.facingMode), null);
		out(group, 'Largest size offered', `${show((caps.width as any)?.max)}×${show((caps.height as any)?.max)}`, null);
		out(group, 'Frames per second', show(caps.frameRate), null);
		out(group, 'Light (torch)', 'torch' in caps ? 'yes' : 'no', 'torch' in caps);
		out(group, 'Zoom', show(caps.zoom), 'zoom' in caps);
		out(group, 'Focus modes', show(caps.focusMode), 'focusMode' in caps);
		out(group, 'Focus distance (m)', show(caps.focusDistance), 'focusDistance' in caps);
		out(group, 'Exposure modes', show(caps.exposureMode), 'exposureMode' in caps);
		out(group, 'Exposure time', show(caps.exposureTime), 'exposureTime' in caps);
		out(group, 'Exposure correction', show(caps.exposureCompensation), 'exposureCompensation' in caps);
		out(group, 'ISO', show(caps.iso), 'iso' in caps);
		out(group, 'White balance modes', show(caps.whiteBalanceMode), 'whiteBalanceMode' in caps);
		out(group, 'Colour temperature', show(caps.colorTemperature), 'colorTemperature' in caps);
		// What really comes when a size is asked for.
		const got: string[] = [];
		for (const [w, h] of SIZES) {
			try {
				await track.applyConstraints({ width: { ideal: w }, height: { ideal: h } });
				const s = track.getSettings();
				got.push(`${w}×${h} → ${s.width}×${s.height}${s.frameRate ? ` @${Math.round(s.frameRate)}` : ''}`);
			} catch {
				got.push(`${w}×${h} → refused`);
			}
		}
		out(group, 'Asked for → got', got.join('; '), null);
		stream.getTracks().forEach((t) => t.stop());
	}
}

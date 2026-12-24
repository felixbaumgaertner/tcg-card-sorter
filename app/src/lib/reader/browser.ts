// The browser side of the reader: loading the two text models and getting pictures from the
// camera. Shared by the dock page and the sorting page.
import { asset } from '$app/paths';
import { keepPlaying, prepareVideo } from './ios';
import { parseDictionary, readPicture, type Model, type Models } from './reader';

export type Engine = 'wasm' | 'webgpu';

// The graphics chip is tried first, but only kept if it reads a known line right (see selfTest).
let gpuFailed = false;
export const bestEngine = (): Engine => ('gpu' in navigator && !gpuFailed ? 'webgpu' : 'wasm');

let cache: { engine: Engine; models: Promise<Models> } | null = null;
/** The engine the models really run on; "wasm" also when the graphics chip was offered but did not work. */
export let usedEngine: Engine | null = null;
/** What the self-test at loading said: the text it read from a painted line, or why it failed. */
export let selfTestNote = '';

const TEST_LINE = 'OGN 123/298';

/**
 * Paints a line of text and reads it with the models. A graphics driver that computes wrongly
 * gives nonsense without any error; this is how it is noticed before the first card.
 */
export async function selfTest(models: Models): Promise<boolean> {
	try {
		const canvas = document.createElement('canvas');
		canvas.width = 480;
		canvas.height = 96;
		const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
		ctx.fillStyle = '#e9e4d8';
		ctx.fillRect(0, 0, 480, 96);
		ctx.fillStyle = '#1d1d24';
		ctx.font = 'bold 44px sans-serif';
		ctx.textBaseline = 'middle';
		ctx.fillText(TEST_LINE, 60, 50);
		const found = await readPicture(ctx.getImageData(0, 0, 480, 96), models, { detSide: 480, retryTurned: false, upright: true });
		const text = found.lines.map((l) => l.text).join(' ');
		selfTestNote = `read "${text}"`;
		return text.replace(/\s/g, '').includes('123/298');
	} catch (e) {
		selfTestNote = e instanceof Error ? e.message : String(e);
		return false;
	}
}

/** The text reader (about 16 MB, fetched once and then kept by the browser). */
export function loadModels(engine: Engine = bestEngine()): Promise<Models> {
	if (cache?.engine === engine) return cache.models;
	const models = loadWith(engine)
		.then(async (loaded) => {
			if (await selfTest(loaded)) return loaded;
			if (engine !== 'webgpu') {
				// Nothing better to fall back to; the pages show the note.
				console.warn(`The reader's self-test failed on the processor: ${selfTestNote}`);
				return loaded;
			}
			throw new Error(`self-test failed on the graphics chip: ${selfTestNote}`);
		})
		.catch(async (e) => {
			// Some browsers offer WebGPU but have no usable graphics chip behind it, or one that computes wrongly.
			if (engine !== 'webgpu') throw e;
			console.warn('The graphics chip is not used; reading on the processor instead.', e);
			gpuFailed = true;
			const loaded = await loadWith('wasm');
			await selfTest(loaded);
			return loaded;
		});
	cache = { engine, models };
	models.catch(() => (cache = null));
	return models;
}

function loadWith(engine: Engine): Promise<Models> {
	return (async () => {
		// Folder that holds the model files (filled by scripts/copy-ocr-assets.mjs).
		const dir = new URL('.', new URL(asset('ocr/ppocr_keys_v1.txt'), location.href)).href;
		const ort = await import('onnxruntime-web');
		const load = async (file: string): Promise<Model> => {
			const session = await ort.InferenceSession.create(dir + file, { executionProviders: [engine] });
			return async (input, dims) => {
				const tensor = new ort.Tensor('float32', input, dims);
				let out;
				try {
					out = await session.run({ [session.inputNames[0]]: tensor });
				} catch (e) {
					// A graphics chip that gives up in mid-run (lost device, out of memory): the next
					// loadModels() starts on the processor. This look fails and stops the machine.
					if (engine === 'webgpu') gpuFailed = true;
					cache = null;
					throw e;
				}
				tensor.dispose();
				const result = out[session.outputNames[0]];
				const data = (await result.getData()) as Float32Array;
				const answer = { data, dims: result.dims };
				result.dispose();
				return answer;
			};
		};
		const dictionary = await (await fetch(`${dir}ppocr_keys_v1.txt`)).text();
		const models = {
			detection: await load('ch_PP-OCRv4_det_infer.onnx'),
			recognition: await load('ch_PP-OCRv4_rec_infer.onnx'),
			chars: parseDictionary(dictionary)
		};
		usedEngine = engine;
		return models;
	})();
}

export interface Camera {
	stream: MediaStream;
	track: MediaStreamTrack;
	width: number;
	height: number;
	hasLight: boolean;
	/** Zoom range, if the camera can zoom. */
	zoom: { min: number; max: number; step: number } | null;
	/** Ends the watch that starts the video again after the page was in the background (iPhones). */
	forget?: () => void;
}

// `torch` and `zoom` are not in TypeScript's built-in types yet.
type Extra = MediaTrackCapabilities & { torch?: boolean; zoom?: { min: number; max: number; step: number } };

/** Starts the back camera on a video element, as close to the wanted size as the phone goes. */
export async function startCamera(video: HTMLVideoElement, width = 3840, height = 2160): Promise<Camera> {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: false,
		video: { facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height } }
	});
	const track = stream.getVideoTracks()[0];
	const caps = (track.getCapabilities?.() ?? {}) as Extra;
	prepareVideo(video);
	video.srcObject = stream;
	await video.play();
	return {
		forget: keepPlaying(video, track, document),
		stream,
		track,
		width: video.videoWidth,
		height: video.videoHeight,
		hasLight: 'torch' in caps,
		zoom: caps.zoom ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1 } : null
	};
}

export function stopCamera(camera: Camera | null, video: HTMLVideoElement | null): void {
	camera?.forget?.();
	camera?.stream.getTracks().forEach((t) => t.stop());
	if (video) video.srcObject = null;
}

export async function setLight(camera: Camera, on: boolean): Promise<void> {
	if (camera.hasLight) await camera.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
}

export async function setZoom(camera: Camera, zoom: number): Promise<void> {
	if (camera.zoom) await camera.track.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] });
}

let scratch: HTMLCanvasElement | null = null;

/** The video's current picture as pixels. */
export function grab(video: HTMLVideoElement): ImageData {
	scratch ??= document.createElement('canvas');
	scratch.width = video.videoWidth;
	scratch.height = video.videoHeight;
	const ctx = scratch.getContext('2d', { willReadFrequently: true })!;
	ctx.drawImage(video, 0, 0);
	return ctx.getImageData(0, 0, scratch.width, scratch.height);
}

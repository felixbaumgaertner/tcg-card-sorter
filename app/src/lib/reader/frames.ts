// A camera can stall (the page was in the background, the phone is busy, the stream broke) and
// the video element then keeps showing its last picture. Reading that picture again would give
// the PREVIOUS card's code for the card that lies there now. So every look waits for a picture
// that the camera delivered after the look began.

/** The parts of a video element this needs (so it can be tested without a browser). */
export interface FrameSource {
	currentTime: number;
	readyState: number;
	ended?: boolean;
	requestVideoFrameCallback?: (done: (now: number, meta: FrameMeta) => void) => number;
	cancelVideoFrameCallback?: (handle: number) => void;
}

/** What the browser says about a picture. Times are on the clock of `performance.now()`. */
export interface FrameMeta {
	mediaTime: number;
	/** When the camera took it (camera streams in Chrome). */
	captureTime?: number;
	/** When the browser handed it to the screen. */
	presentationTime?: number;
}

/** Without a capture time: a picture shown this soon after the look began may have been taken before it. */
export const PIPELINE_MS = 300;

export class StaleCamera extends Error {
	constructor(waited: number) {
		super(`The camera delivered no new picture within ${waited} ms.`);
		this.name = 'StaleCamera';
	}
}

/**
 * Resolves when the video shows a picture that the camera TOOK after `since` (default: the call).
 * After a stall browsers hand out pictures that waited in the pipeline; those still show the
 * previous card and are passed over. Rejects with `StaleCamera` if no fresh one comes in time.
 */
export function nextFrame(video: FrameSource, timeoutMs = 1500, since: number = performance.now()): Promise<void> {
	return new Promise((resolve, reject) => {
		if (video.readyState < 2 || video.ended) return reject(new StaleCamera(0));
		const before = video.currentTime;
		let over = false;
		let handle = 0;
		let poll: ReturnType<typeof setInterval> | null = null;
		const finish = (fresh: boolean) => {
			if (over) return;
			over = true;
			clearTimeout(timer);
			if (poll) clearInterval(poll);
			if (handle && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(handle);
			if (fresh) resolve();
			else reject(new StaleCamera(timeoutMs));
		};
		const timer = setTimeout(() => finish(false), timeoutMs);
		if (video.requestVideoFrameCallback) {
			const wait = () => {
				handle = video.requestVideoFrameCallback!((now, meta) => {
					handle = 0;
					const taken = meta?.captureTime ?? (meta?.presentationTime ?? now) - PIPELINE_MS;
					if (taken >= since) finish(true);
					else wait();
				});
			};
			wait();
		} else {
			// Older browsers: the video's clock moves on with every new picture.
			// No times to go by: the second new picture, so that one already on its way does not count.
			let seen = before;
			let fresh = 0;
			poll = setInterval(() => {
				if (video.currentTime === seen) return;
				seen = video.currentTime;
				if (++fresh >= 2) finish(true);
			}, 20);
		}
	});
}

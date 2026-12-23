// A camera can stall (the page was in the background, the phone is busy, the stream broke) and
// the video element then keeps showing its last picture. Reading that picture again would give
// the PREVIOUS card's code for the card that lies there now. So every look waits for a picture
// that the camera delivered after the look began.

/** The parts of a video element this needs (so it can be tested without a browser). */
export interface FrameSource {
	currentTime: number;
	readyState: number;
	ended?: boolean;
	requestVideoFrameCallback?: (done: (now: number, meta: { mediaTime: number }) => void) => number;
	cancelVideoFrameCallback?: (handle: number) => void;
}

export class StaleCamera extends Error {
	constructor(waited: number) {
		super(`The camera delivered no new picture within ${waited} ms.`);
		this.name = 'StaleCamera';
	}
}

/**
 * Resolves when the video shows a picture newer than the one it showed at the call.
 * Rejects with `StaleCamera` if none comes in time.
 */
export function nextFrame(video: FrameSource, timeoutMs = 1500): Promise<void> {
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
			handle = video.requestVideoFrameCallback(() => {
				handle = 0;
				finish(true);
			});
		} else {
			// Older browsers: the video's clock moves on with every new picture.
			poll = setInterval(() => video.currentTime !== before && finish(true), 20);
		}
	});
}

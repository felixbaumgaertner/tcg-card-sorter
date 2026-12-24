// Two habits of Safari on iPhones that would stop the camera picture, and what is done about
// them. Kept apart from browser.ts so that it can be tested without a browser.
//
// 1. A video element without `playsinline` opens full screen on an iPhone, and one that is not
//    muted may not start by itself. The pages write both into their <video>; this makes sure.
// 2. When the page was in the background (another app, the lock screen, a phone call) Safari
//    pauses the video element and does not start it again. The picture then stands still and
//    every look fails with "no new picture". On coming back the video is started again.

/** The parts of a video element used here. */
export interface VideoLike {
	muted: boolean;
	playsInline?: boolean;
	paused: boolean;
	setAttribute(name: string, value: string): void;
	play(): Promise<void>;
}

/** The parts of `document` used here. */
export interface DocumentLike {
	visibilityState: string;
	addEventListener(type: 'visibilitychange', heard: () => void): void;
	removeEventListener(type: 'visibilitychange', heard: () => void): void;
}

/** Before `play()`: in the page, without sound. */
export function prepareVideo(video: VideoLike): void {
	video.muted = true;
	video.playsInline = true;
	// Older iPhones read the attribute, not the property.
	video.setAttribute('playsinline', '');
	video.setAttribute('muted', '');
}

/**
 * Starts the video again whenever the page comes back to the front and the camera still runs.
 * Returns the function that ends this. A camera that Safari has ended is left alone: the look's
 * "no new picture" then tells the owner, and the camera must be started anew.
 */
export function keepPlaying(video: VideoLike, track: { readyState: string }, doc: DocumentLike): () => void {
	const heard = () => {
		if (doc.visibilityState !== 'visible' || !video.paused || track.readyState !== 'live') return;
		video.play().catch(() => {
			/* not allowed without a tap: the look reports the still picture */
		});
	};
	doc.addEventListener('visibilitychange', heard);
	return () => doc.removeEventListener('visibilitychange', heard);
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextFrame, StaleCamera, type FrameSource } from './frames';

describe('waiting for a new camera picture', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('resolves when the camera delivers a picture', async () => {
		let deliver: (() => void) | null = null;
		const video: FrameSource = { currentTime: 1, readyState: 4, requestVideoFrameCallback: (done) => ((deliver = () => done(performance.now(), { mediaTime: 0, captureTime: performance.now() })), 7), cancelVideoFrameCallback: vi.fn() };
		const waiting = nextFrame(video, 1000);
		await vi.advanceTimersByTimeAsync(30);
		deliver!();
		await expect(waiting).resolves.toBeUndefined();
	});

	it('pictures taken before the look began are passed over, however late they are shown', async () => {
		const sent: ((taken: number | undefined, shown: number) => void)[] = [];
		const video: FrameSource = { currentTime: 1, readyState: 4, requestVideoFrameCallback: (done) => (sent.push((captureTime, shown) => done(shown, { mediaTime: 0, captureTime, presentationTime: shown })), sent.length), cancelVideoFrameCallback: vi.fn() };
		const t0 = performance.now();
		let fresh = false;
		const waiting = nextFrame(video, 1000).then(() => (fresh = true));
		// The camera stalled: two pictures of the previous card come out of the pipeline first.
		await vi.advanceTimersByTimeAsync(50);
		sent.at(-1)!(t0 - 400, t0 + 50);
		await vi.advanceTimersByTimeAsync(50);
		sent.at(-1)!(t0 - 20, t0 + 100);
		await vi.advanceTimersByTimeAsync(1);
		expect(fresh).toBe(false);
		sent.at(-1)!(t0 + 60, t0 + 130);
		await waiting;
		expect(fresh).toBe(true);
		// Without a capture time: only a picture shown 300 ms after the look began counts.
		const blind = nextFrame(video, 1000).then(() => 'fresh', () => 'stale');
		const t1 = performance.now();
		sent.at(-1)!(undefined, t1 + 100);
		await vi.advanceTimersByTimeAsync(350);
		sent.at(-1)!(undefined, t1 + 350);
		expect(await blind).toBe('fresh');
		// Only old pictures until the time is up: an error.
		const stale = nextFrame(video, 300).then(() => 'fresh', () => 'stale');
		sent.at(-1)!(performance.now() - 500, performance.now());
		await vi.advanceTimersByTimeAsync(301);
		expect(await stale).toBe('stale');
	});

	it('a stalled camera is an error, not an old picture', async () => {
		const cancel = vi.fn();
		const video: FrameSource = { currentTime: 1, readyState: 4, requestVideoFrameCallback: () => 7, cancelVideoFrameCallback: cancel };
		const waiting = nextFrame(video, 1000);
		const caught = waiting.catch((e) => e);
		await vi.advanceTimersByTimeAsync(1001);
		expect(await caught).toBeInstanceOf(StaleCamera);
		expect(cancel).toHaveBeenCalledWith(7);
	});

	it('without the frame callback it watches the video clock', async () => {
		const video: FrameSource = { currentTime: 1, readyState: 4 };
		const waiting = nextFrame(video, 1000);
		await vi.advanceTimersByTimeAsync(100);
		video.currentTime = 1.033;
		await vi.advanceTimersByTimeAsync(25);
		// The first new picture may have been on its way already; the second counts.
		video.currentTime = 1.066;
		await vi.advanceTimersByTimeAsync(25);
		await expect(waiting).resolves.toBeUndefined();
		const stuck = nextFrame({ currentTime: 5, readyState: 4 }, 500).catch((e) => e);
		await vi.advanceTimersByTimeAsync(501);
		expect(await stuck).toBeInstanceOf(StaleCamera);
	});

	it('a camera that is not running is refused at once', async () => {
		await expect(nextFrame({ currentTime: 0, readyState: 0 })).rejects.toBeInstanceOf(StaleCamera);
		await expect(nextFrame({ currentTime: 0, readyState: 4, ended: true })).rejects.toBeInstanceOf(StaleCamera);
	});
});

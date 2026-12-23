import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextFrame, StaleCamera, type FrameSource } from './frames';

describe('waiting for a new camera picture', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('resolves when the camera delivers a picture', async () => {
		let deliver: (() => void) | null = null;
		const video: FrameSource = { currentTime: 1, readyState: 4, requestVideoFrameCallback: (done) => ((deliver = () => done(0, { mediaTime: 0 })), 7), cancelVideoFrameCallback: vi.fn() };
		const waiting = nextFrame(video, 1000);
		await vi.advanceTimersByTimeAsync(30);
		deliver!();
		await expect(waiting).resolves.toBeUndefined();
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

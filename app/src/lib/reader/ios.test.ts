import { describe, expect, it } from 'vitest';
import { keepPlaying, prepareVideo, type DocumentLike, type VideoLike } from './ios';

function video(): VideoLike & { attrs: Record<string, string>; plays: number; refuse: boolean } {
	return {
		muted: false,
		playsInline: false,
		paused: true,
		attrs: {},
		plays: 0,
		refuse: false,
		setAttribute(name, value) {
			this.attrs[name] = value;
		},
		play() {
			this.plays++;
			if (this.refuse) return Promise.reject(new Error('NotAllowedError'));
			this.paused = false;
			return Promise.resolve();
		}
	};
}

function doc(): DocumentLike & { heard: (() => void)[]; show(state: string): void } {
	return {
		visibilityState: 'visible',
		heard: [],
		addEventListener(_type, heard) {
			this.heard.push(heard);
		},
		removeEventListener(_type, heard) {
			this.heard = this.heard.filter((h) => h !== heard);
		},
		show(state) {
			this.visibilityState = state;
			for (const h of [...this.heard]) h();
		}
	};
}

describe('camera picture on an iPhone', () => {
	it('the video plays in the page and without sound', () => {
		const v = video();
		prepareVideo(v);
		expect(v.muted).toBe(true);
		expect(v.playsInline).toBe(true);
		expect(v.attrs).toEqual({ playsinline: '', muted: '' });
	});

	it('a video that Safari paused in the background is started again on coming back', () => {
		const v = video();
		const d = doc();
		const track = { readyState: 'live' };
		v.paused = false;
		const forget = keepPlaying(v, track, d);
		d.show('hidden');
		expect(v.plays).toBe(0);
		v.paused = true;
		d.show('visible');
		expect(v.plays).toBe(1);
		// Running: nothing to do.
		d.show('hidden');
		d.show('visible');
		expect(v.plays).toBe(1);
		forget();
		v.paused = true;
		d.show('visible');
		expect(v.plays).toBe(1);
		expect(d.heard).toEqual([]);
	});

	it('an ended camera is not played, and a refused start throws nothing', async () => {
		const v = video();
		const d = doc();
		const track = { readyState: 'ended' };
		keepPlaying(v, track, d);
		d.show('visible');
		expect(v.plays).toBe(0);
		track.readyState = 'live';
		v.refuse = true;
		d.show('visible');
		expect(v.plays).toBe(1);
		await Promise.resolve();
		expect(v.paused).toBe(true);
	});
});

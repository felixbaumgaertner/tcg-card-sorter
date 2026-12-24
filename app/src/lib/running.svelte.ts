// Set by the sorting page while a run is going or paused. The "new version: reload now" offer
// hides meanwhile: a reload would forget the run (the machine keeps its card numbers, the page
// would not).
export const running = $state({ on: false });

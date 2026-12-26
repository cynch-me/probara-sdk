import { CAPTURE_SLOT, type CaptureSlot } from './capture-slot.js';
import { openChannel } from './story-channel.js';

// Before the preview loads: a module of it may ask whether it renders for a capture, and an addon looks for the channel.
openChannel();
const slot: CaptureSlot = { snap: () => Promise.resolve() };
Reflect.set(globalThis, CAPTURE_SLOT, slot);

import { Channel } from 'storybook/internal/channels';
import { addons } from 'storybook/preview-api';
import { CAPTURE_SLOT, type CaptureSlot } from './capture-slot.js';

// Before the preview loads: a module of it may ask whether it renders for a capture, and an addon keeps the channel it
// finds then. Without one, Storybook gives each caller a channel of its own, and no addon hears that a story rendered.
if (!addons.hasChannel()) addons.setChannel(new Channel({}));
const slot: CaptureSlot = { snap: () => Promise.resolve() };
Reflect.set(globalThis, CAPTURE_SLOT, slot);

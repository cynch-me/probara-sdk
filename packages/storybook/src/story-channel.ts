import { Channel } from 'storybook/internal/channels';
import { addons } from 'storybook/preview-api';

/**
 * Gives the page the channel an addon keeps when it finds one. Without it, Storybook gives each caller a channel of its
 * own, and no addon hears that a story rendered.
 */
export function openChannel(): void {
  if (!addons.hasChannel()) addons.setChannel(new Channel({}));
}

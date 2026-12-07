/** The feedback widget's words, in English and Spanish, chosen from the browser language. */

export type FeedbackLocale = 'en' | 'es';

export interface FeedbackStrings {
  /** The launcher's label and the feedback form's heading. */
  sendFeedback: string;
  /** The crash-report dialog's heading, and what it asks under it. */
  crashTitle: string;
  crashBody: string;
  name: string;
  email: string;
  message: string;
  /** The message field of the crash-report dialog. */
  whatHappened: string;
  send: string;
  cancel: string;
  close: string;
  /** The brand line at the top of the card. */
  brand: string;
  done: string;
  failed: string;
  addScreenshot: string;
  removeScreenshot: string;
  /** The text alternative of the screenshot thumbnail. */
  screenshot: string;
}

const EN: FeedbackStrings = {
  sendFeedback: 'Send feedback',
  crashTitle: 'Something went wrong',
  crashBody: 'Tell us what happened, and we will look into it.',
  name: 'Name (optional)',
  email: 'Email (optional)',
  message: 'Message',
  whatHappened: 'What happened?',
  send: 'Send',
  cancel: 'Cancel',
  close: 'Close',
  brand: 'Probara',
  done: 'Thank you! Your feedback was sent.',
  failed: 'Your feedback could not be sent. Try again in a few minutes.',
  addScreenshot: 'Add a screenshot',
  removeScreenshot: 'Remove screenshot',
  screenshot: 'Screenshot',
};

const ES: FeedbackStrings = {
  sendFeedback: 'Enviar comentarios',
  crashTitle: 'Algo salió mal',
  crashBody: 'Cuéntanos qué pasó y lo revisaremos.',
  name: 'Nombre (opcional)',
  email: 'Correo electrónico (opcional)',
  message: 'Mensaje',
  whatHappened: '¿Qué pasó?',
  send: 'Enviar',
  cancel: 'Cancelar',
  close: 'Cerrar',
  brand: 'Probara',
  done: '¡Gracias! Tus comentarios se enviaron.',
  failed: 'No se pudieron enviar tus comentarios. Inténtalo de nuevo en unos minutos.',
  addScreenshot: 'Agregar una captura de pantalla',
  removeScreenshot: 'Quitar la captura de pantalla',
  screenshot: 'Captura de pantalla',
};

/** The strings of `locale`, or of the browser language: Spanish for `es` and its regions, English otherwise. */
export function feedbackStrings(locale?: FeedbackLocale): FeedbackStrings {
  if (locale !== undefined) return locale === 'es' ? ES : EN;
  try {
    const language = typeof navigator === 'undefined' ? '' : navigator.language;
    return language.toLowerCase().startsWith('es') ? ES : EN;
  } catch {
    return EN;
  }
}

import ComponentRelay from '@standardnotes/component-relay';
import { EchoGuard } from './echoGuard';
import { boardPreview } from './preview';

/**
 * Plain-text note bridge to Standard Notes, doing what
 * @standardnotes/editor-kit did for this editor. The kit bundles a 2022
 * copy of the component relay that posts to the host with targetOrigin
 * "null" on the native mobile app, which throws, so the note was never
 * requested. Relay 2.3.2 falls back to "*".
 */

export interface StreamedNote {
  uuid: string;
  isMetadataUpdate?: boolean;
  content: {
    text?: string;
    preview_plain?: string;
    preview_html?: string;
  };
}

export interface NoteBridgeDelegate {
  setEditorRawText(text: string, noteId: string): void;
  clearUndoHistory(): void;
}

// The part of ComponentRelay used here; tests pass a fake.
interface Relay {
  streamContextItem(callback: (note: StreamedNote) => void): void;
  saveItemWithPresave(note: StreamedNote, presave: () => void): void;
  getComponentDataValueForKey(key: string): unknown;
  setComponentDataValueForKey(key: string, value: unknown): void;
  readonly environment?: string;
  readonly platform?: string;
}

const createRelay = (): Relay => {
  const relay: ComponentRelay = new ComponentRelay({
    targetWindow: window,
    options: { coallesedSaving: true, coallesedSavingDelay: 350 },
    onReady: () => {
      if (relay.platform) {
        document.documentElement.classList.add(relay.platform);
      }
    },
    handleRequestForContentHeight: () => undefined,
  });
  return relay as unknown as Relay;
};

export class NoteBridge {
  private note?: StreamedNote;
  private echoGuard = new EchoGuard();
  // What the editor last saved; the board the user is looking at.
  private lastSaved?: string;
  // The note whose text the editor shows. A metadata-only stream of the
  // next note can arrive before its text, so this.note alone cannot tell
  // when the text switches notes.
  private shownNoteId?: string;

  constructor(
    private delegate: NoteBridgeDelegate,
    private relay: Relay = createRelay()
  ) {
    relay.streamContextItem((note) => {
      // A metadata-only item of another note has no text yet; taking it as
      // the save target would write this board into that note.
      if (!note.isMetadataUpdate || note.uuid === this.shownNoteId) {
        this.note = note;
      }
      if (note.isMetadataUpdate) {
        return;
      }
      const isNewNote = this.shownNoteId !== note.uuid;
      this.shownNoteId = note.uuid;
      const text = note.content?.text || '';
      if (isNewNote) {
        this.lastSaved = undefined;
      }
      if (this.echoGuard.isStaleEcho(note.uuid, text, this.lastSaved ?? text)) {
        return;
      }
      this.delegate.setEditorRawText(text, note.uuid);
      // The editor now shows this text, so a late echo of an older save
      // must be compared against it, not against the save it replaced.
      this.lastSaved = text;
      if (isNewNote) {
        this.delegate.clearUndoHistory();
      }
    });
  }

  get environment(): string | undefined {
    return this.relay.environment;
  }

  get platform(): string | undefined {
    return this.relay.platform;
  }

  /** Reads a value the app keeps on the component item (not on the note). */
  getPreference(key: string): unknown {
    return this.relay.getComponentDataValueForKey(key);
  }

  setPreference(key: string, value: unknown): void {
    this.relay.setComponentDataValueForKey(key, value);
  }

  onEditorValueChanged(text: string): void {
    const note = this.note;
    if (!note) {
      return;
    }
    // component-relay sends the pending note when the app switches to another,
    // but keeps it queued, to go out again with the next save.
    const queue = this.relay as unknown as {
      pendingSaveTimeout?: unknown;
      pendingSaveItems?: unknown[];
      sentMessages?: Array<{ action: string; data?: unknown }>;
    };
    if (!queue.pendingSaveTimeout) {
      queue.pendingSaveItems = [];
    }
    // It also keeps every message it sent, to match the replies, which need
    // only the id and the callback; each save holds the whole note.
    for (const message of queue.sentMessages ?? []) {
      if (message.action === 'save-items') {
        message.data = {};
      }
    }
    this.lastSaved = text;
    this.echoGuard.recordSave(text);
    const apply = () => {
      note.content.text = text;
      note.content.preview_plain = boardPreview(text);
      note.content.preview_html = undefined;
    };
    // Now too: a save of another note can take this one's place in the queue.
    apply();
    this.relay.saveItemWithPresave(note, apply);
  }
}

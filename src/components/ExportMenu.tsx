import React, { useEffect, useRef, useState } from 'react';
import { IconDownload } from '@tabler/icons-react';
import { KanbanBoard } from '../../types/kanban';
import { COPY_FEEDBACK_MS, copyText } from '../lib/clipboard';
import { toCsv, toJson } from '../lib/exportBoard';
import { QuadrantNames } from '../lib/quadrants';

interface ExportMenuProps {
  board: KanbanBoard;
  quadrantNames: QuadrantNames;
}

const download = (text: string, fileName: string, type: string) => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
};

/**
 * Takes the whole board out of the note as JSON or CSV, copied or saved as
 * a file. It always exports everything, whatever the search is showing.
 */
export const ExportMenu = ({ board, quadrantNames }: ExportMenuProps) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The outcome of the last copy, shown for a moment.
  const [copied, setCopied] = useState<{ ok: boolean } | null>(null);
  const copy = async (text: string) => setCopied({ ok: await copyText(text) });

  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(null), COPY_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open]);

  const items: Array<[string, () => void]> = [
    ['Copy JSON', () => void copy(toJson(board))],
    ['Copy CSV', () => void copy(toCsv(board, quadrantNames))],
    ['Download JSON', () => download(toJson(board), 'kanban-board.json', 'application/json')],
    ['Download CSV', () => download(toCsv(board, quadrantNames), 'kanban-board.csv', 'text/csv')],
  ];

  return (
    <div className="kbn-export" ref={rootRef}>
      <button
        type="button"
        className="kbn-btn kbn-btn-ghost kbn-toolbar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Export"
        title="Export"
        onClick={() => setOpen(!open)}
      >
        <IconDownload size={16} stroke={1.5} />
      </button>
      {open && (
        <div className="kbn-export-menu" role="menu">
          {items.map(([name, action]) => (
            <button
              key={name}
              type="button"
              role="menuitem"
              className="kbn-btn kbn-btn-ghost"
              onClick={() => {
                action();
                setOpen(false);
              }}
            >
              {name}
            </button>
          ))}
        </div>
      )}
      {copied && (
        <div className="kbn-toast" role="status">
          {copied.ok ? 'Copied' : 'Copy failed'}
        </div>
      )}
    </div>
  );
};

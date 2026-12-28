import { KanbanBoard, KanbanCard, KanbanLane } from '../../types/kanban';
import { stripIdMarker, unescapeTitle } from './ids';
import { parseLabelColors } from './labelColors';
import { QUADRANTS, QuadrantNames, toQuadrant } from './quadrants';
import { EditorInterface, ParsingErrors } from '../../types/editor';

enum Scope {
  Board = 'Board',
  Lane = 'Lane',
  Card = 'Card',
  Comments = 'Comments',
  Checklist = 'Checklist',
}

// The parser is tolerant on input and the converter strict on output, so
// notes edited elsewhere still load and are rewritten in the canonical form.
const LANE = /^#{1,2}\s+([\s\S]*)$/;
const CARD = /^[*+-]\s+([\s\S]*)$/;
const FIELD = /^ {2,}[*+-]\s+(description|due|label|quadrant):\s?([\s\S]*)$/i;
const LIST_HEADER = /^( {2,})[*+-]\s+(comments|checklist):\s*$/i;
const CONTINUATION = /^ {4,}>(?:\s([\s\S]*))?$/;
const CHECKLIST_ITEM = /^ +\[([xX ])\] ([\s\S]+)$/;
// Written between the lane title and its id: "# Shipped [done] [id:x]".
const DONE_MARKER = /\s*(?<!\\)\[done\]$/i;
// Renamed quadrants, before the first lane: "Quadrants: A | B | C | D".
const QUADRANT_NAMES = /^quadrants:\s*([\s\S]*)$/i;
// Label colors, before the first lane: "Labels: urgent=red, work=blue".
const LABEL_COLORS_LINE = /^labels?:\s*([\s\S]*)$/i;
const COMMENT_ITEM = /^( +)[*+-](?: ([\s\S]*))?$/;

// One leading tab is one indentation level (2 spaces). Tabs further into
// the line are content and stay untouched.
const expandLeadingTabs = (line: string): string =>
  line.replace(/^[ \t]+/, (indent) => indent.replace(/\t/g, '  '));

/**
 * Parses our Markdown code and transforms it into a state object
 * @param {string} markdown
 * @return {EditorInterface}
 */
export const parseMarkdown = (markdown: string): EditorInterface => {
  const boardData: KanbanBoard = {
    lanes: [],
  };
  const lines = markdown.split(/\r?\n|\r$/);
  let laneIndex = -1; // a value of -1 denotes that we aren't in a lane
  let cardIndex = -1; // or card
  let scope = Scope.Board;
  // Comment items must be indented deeper than their "Comments:" header,
  // otherwise a comment such as "Due: friday" would be read as a field.
  let commentsIndent = 0;
  const parsingErrors: ParsingErrors[] = [];
  const preamble: string[] = [];
  let quadrantNames: QuadrantNames | undefined;
  let labelColors: Record<string, string> | undefined;
  // The raw lines behind each single-value field of the current card. A
  // repeated field overwrites the first, so those lines are handed back as
  // extra lines instead of vanishing; the repeat then wins on every load.
  const extraRows = new Map<object, Array<{ text: string; index: number }>>();
  let fieldLines: Record<string, Array<{ text: string; index: number }>> = {};
  for (let i = 0; i < lines.length; ++i) {
    const line = lines[i];
    // Keeps the raw line under the card or lane it was written in so the
    // converter writes it back in place; otherwise it would drift to the
    // end of the note on every save.
    const reject = (message: string, text = line, lineIndex = i) => {
      parsingErrors.push({
        message,
        lineIndex,
        laneIndex,
        cardIndex,
        lineText: text,
      });
      const owner =
        cardIndex >= 0 ? boardData.lanes[laneIndex].cards[cardIndex] : boardData.lanes[laneIndex];
      if (owner) {
        // Sorted by source line: a repeated field hands back an earlier
        // line after later ones were rejected, and the next load must see
        // the same order or the lines swap on every save.
        const rows = extraRows.get(owner) ?? [];
        let at = rows.length;
        while (at > 0 && rows[at - 1].index > lineIndex) {
          at -= 1;
        }
        rows.splice(at, 0, { text, index: lineIndex });
        extraRows.set(owner, rows);
        owner.extraLines = rows.map((row) => row.text);
      } else {
        preamble.push(text);
      }
    };

    // Marks `field` as written by this line; an earlier line for the same
    // field goes back to the card as an extra line.
    const claimField = (field: string) => {
      (fieldLines[field] ?? []).forEach(({ text, index }) =>
        reject(`Repeated ${field} field, using the last one`, text, index)
      );
      fieldLines[field] = [{ text: line, index: i }];
    };

    // The converter owns blank-line separators, so blanks carry no data.
    if (!line.trim()) {
      continue;
    }
    const norm = expandLeadingTabs(line);
    const laneMatch = LANE.exec(norm);
    const cardMatch = CARD.exec(norm);
    const fieldMatch = FIELD.exec(norm);
    const listMatch = LIST_HEADER.exec(norm);
    const continuation = CONTINUATION.exec(norm);
    const itemMatch = scope === Scope.Checklist ? CHECKLIST_ITEM.exec(norm) : null;
    const namesMatch = laneIndex < 0 ? QUADRANT_NAMES.exec(norm) : null;
    const colorsMatch = laneIndex < 0 ? LABEL_COLORS_LINE.exec(norm) : null;
    const commentMatch = scope === Scope.Comments ? COMMENT_ITEM.exec(norm) : null;

    if (namesMatch) {
      const names = namesMatch[1].split('|').map((name) => name.trim());
      if (names.length !== QUADRANTS.length || names.some((name) => !name)) {
        reject('Quadrants needs four names separated by |');
        continue;
      }
      // The converter writes the canonical line above the preamble, so the
      // first line stays first on every save and a repeat never takes over.
      if (quadrantNames) {
        reject('Repeated Quadrants line, using the first one');
        continue;
      }
      quadrantNames = Object.fromEntries(QUADRANTS.map((q, i) => [q, names[i]])) as QuadrantNames;
    } else if (colorsMatch) {
      const colors = parseLabelColors(colorsMatch[1]);
      if (!colors) {
        reject('Labels needs name=color pairs, as in urgent=red');
        continue;
      }
      if (labelColors) {
        reject('Repeated Labels line, using the first one');
        continue;
      }
      labelColors = colors;
    } else if (laneMatch) {
      laneIndex += 1;
      cardIndex = -1;
      scope = Scope.Lane;
      fieldLines = {};
      const { title, id } = stripIdMarker(laneMatch[1]);
      const lane: KanbanLane = {
        title: unescapeTitle(title.replace(DONE_MARKER, '').trim()),
        cards: [],
      };
      if (DONE_MARKER.test(title)) {
        lane.done = true;
      }
      if (id) {
        lane.id = id;
      }
      boardData.lanes.push(lane);
    } else if (cardMatch) {
      if (boardData.lanes.length === 0) {
        reject('Cannot add cards before adding lanes!');
        continue;
      }
      const { title, id } = stripIdMarker(cardMatch[1]);
      const card: KanbanCard = { title: unescapeTitle(title) };
      if (id) {
        card.id = id;
      }
      cardIndex += 1;
      fieldLines = {};
      scope = Scope.Card;
      boardData.lanes[laneIndex].cards.push(card);
    } else if (commentMatch && commentMatch[1].length > commentsIndent) {
      if (cardIndex < 0) {
        reject('Cannot add comments before adding a card!');
        continue;
      }
      boardData.lanes[laneIndex].cards[cardIndex].comments!.push(commentMatch[2] ?? '');
    } else if (fieldMatch) {
      if (cardIndex < 0) {
        reject('Cannot add card fields before adding a card!');
        continue;
      }
      const card = boardData.lanes[laneIndex].cards[cardIndex];
      const field = fieldMatch[1].toLowerCase();
      if (field === 'quadrant') {
        const quadrant = toQuadrant(fieldMatch[2]);
        if (!quadrant) {
          reject('Unknown quadrant');
          continue;
        }
        claimField(field);
        card.quadrant = quadrant;
      } else {
        // An empty value is never written back, so as a repeat it would
        // replace the earlier line with nothing and drop its text.
        if (fieldMatch[2] === '' && fieldLines[field]) {
          continue;
        }
        claimField(field);
        if (field === 'description') {
          // A repeat starts a new description, not a continuation of the old.
          delete card.description;
        }
        card[field as 'description' | 'due' | 'label'] = fieldMatch[2];
      }
    } else if (continuation) {
      // Multiline description continuation: "    > more text" appends to
      // the current card's description, keeping the note readable as
      // blockquoted Markdown.
      if (cardIndex < 0) {
        reject('Cannot add card fields before adding a card!');
        continue;
      }
      const text = continuation[1] ?? '';
      const card = boardData.lanes[laneIndex].cards[cardIndex];
      (fieldLines.description ??= []).push({ text: line, index: i });
      // `!== undefined`, not truthiness: an empty first line still counts.
      card.description = card.description !== undefined ? `${card.description}\n${text}` : text;
    } else if (listMatch) {
      if (cardIndex < 0) {
        reject('Cannot add card fields before adding a card!');
        continue;
      }
      const card = boardData.lanes[laneIndex].cards[cardIndex];
      if (listMatch[2].toLowerCase() === 'comments') {
        scope = Scope.Comments;
        commentsIndent = listMatch[1].length;
        card.comments ??= [];
      } else {
        scope = Scope.Checklist;
        card.checklist ??= [];
      }
    } else if (itemMatch) {
      if (cardIndex < 0) {
        reject('Cannot add checklist items before adding a card!');
        continue;
      }
      boardData.lanes[laneIndex].cards[cardIndex].checklist!.push({
        done: itemMatch[1].toLowerCase() === 'x',
        text: itemMatch[2],
      });
    } else {
      reject('Cannot parse line');
    }
  }
  return {
    boardData,
    parsingErrors,
    preamble,
    quadrantNames,
    labelColors,
  };
};

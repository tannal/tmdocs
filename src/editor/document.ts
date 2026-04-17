import type {
  BlockNode,
  CaretPoint,
  DocumentModel,
  ImageBlock,
  ParagraphBlock,
  SelectionRange,
  TableBlock,
} from './types';

const createId = (): string => {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }

  return `id-${Math.random().toString(36).slice(2, 10)}`;
};

export const createParagraph = (text = ''): ParagraphBlock => ({
  id: createId(),
  type: 'paragraph',
  text,
});

export const createImageBlock = (
  src: string,
  width: number,
  height: number,
  alt?: string,
): ImageBlock => ({
  id: createId(),
  type: 'image',
  src,
  width,
  height,
  alt,
});

export const createTableBlock = (rows = 2, cols = 2): TableBlock => ({
  id: createId(),
  type: 'table',
  rows: Array.from({ length: Math.max(1, rows) }, () =>
    Array.from({ length: Math.max(1, cols) }, () => ''),
  ),
});

export const createInitialDocument = (): DocumentModel => ({
  blocks: [createParagraph('开始输入，或直接粘贴文本 / 图片。')],
});

export const cloneDocument = (doc: DocumentModel): DocumentModel =>
  JSON.parse(JSON.stringify(doc)) as DocumentModel;

export const normalizeDocument = (doc: DocumentModel): DocumentModel => {
  if (doc.blocks.length === 0) {
    return { blocks: [createParagraph('')] };
  }

  const blocks = doc.blocks.map((block) => {
    if (block.type === 'table') {
      const safeRows = block.rows.length > 0 ? block.rows : [['']];
      return {
        ...block,
        rows: safeRows.map((row) => (row.length > 0 ? [...row] : [''])),
      };
    }

    return { ...block } as BlockNode;
  });

  return { blocks };
};

export const getBlockStartPoint = (blockIndex: number, block: BlockNode): CaretPoint => {
  if (block.type === 'paragraph') {
    return { blockIndex, kind: 'paragraph', offset: 0 };
  }

  if (block.type === 'image') {
    return { blockIndex, kind: 'image', offset: 0 };
  }

  return { blockIndex, kind: 'table', row: 0, col: 0, offset: 0 };
};

export const getBlockEndPoint = (blockIndex: number, block: BlockNode): CaretPoint => {
  if (block.type === 'paragraph') {
    return { blockIndex, kind: 'paragraph', offset: block.text.length };
  }

  if (block.type === 'image') {
    return { blockIndex, kind: 'image', offset: 1 };
  }

  const row = block.rows.length - 1;
  const col = block.rows[row].length - 1;
  return {
    blockIndex,
    kind: 'table',
    row,
    col,
    offset: block.rows[row][col].length,
  };
};

export const getDocumentStart = (doc: DocumentModel): CaretPoint =>
  getBlockStartPoint(0, doc.blocks[0]);

export const getDocumentEnd = (doc: DocumentModel): CaretPoint =>
  getBlockEndPoint(doc.blocks.length - 1, doc.blocks[doc.blocks.length - 1]);

export const clampPoint = (doc: DocumentModel, point: CaretPoint): CaretPoint => {
  const safeDoc = normalizeDocument(doc);
  const blockIndex = Math.min(Math.max(point.blockIndex, 0), safeDoc.blocks.length - 1);
  const block = safeDoc.blocks[blockIndex];

  if (block.type === 'paragraph') {
    const offset = point.kind === 'paragraph' ? point.offset : 0;
    return {
      blockIndex,
      kind: 'paragraph',
      offset: Math.min(Math.max(offset, 0), block.text.length),
    };
  }

  if (block.type === 'image') {
    const offset = point.kind === 'image' && point.offset === 1 ? 1 : 0;
    return { blockIndex, kind: 'image', offset };
  }

  const row = point.kind === 'table' ? Math.min(Math.max(point.row, 0), block.rows.length - 1) : 0;
  const col = point.kind === 'table'
    ? Math.min(Math.max(point.col, 0), block.rows[row].length - 1)
    : 0;
  const offset = point.kind === 'table' ? point.offset : 0;

  return {
    blockIndex,
    kind: 'table',
    row,
    col,
    offset: Math.min(Math.max(offset, 0), block.rows[row][col].length),
  };
};

export const clampSelection = (doc: DocumentModel, selection: SelectionRange): SelectionRange => ({
  anchor: clampPoint(doc, selection.anchor),
  focus: clampPoint(doc, selection.focus),
});

export const pointTextBefore = (doc: DocumentModel, point: CaretPoint): string => {
  const block = doc.blocks[point.blockIndex];

  if (block.type === 'paragraph' && point.kind === 'paragraph') {
    return block.text.slice(0, point.offset);
  }

  if (block.type === 'table' && point.kind === 'table') {
    return block.rows[point.row][point.col].slice(0, point.offset);
  }

  return '';
};

export const pointTextAfter = (doc: DocumentModel, point: CaretPoint): string => {
  const block = doc.blocks[point.blockIndex];

  if (block.type === 'paragraph' && point.kind === 'paragraph') {
    return block.text.slice(point.offset);
  }

  if (block.type === 'table' && point.kind === 'table') {
    return block.rows[point.row][point.col].slice(point.offset);
  }

  return '';
};

export const documentToPlainText = (doc: DocumentModel): string =>
  doc.blocks
    .map((block) => {
      if (block.type === 'paragraph') {
        return block.text;
      }

      if (block.type === 'image') {
        return '[image]';
      }

      return block.rows.map((row) => row.join('\t')).join('\n');
    })
    .join('\n');

export const movePointLeft = (doc: DocumentModel, point: CaretPoint): CaretPoint => {
  const safePoint = clampPoint(doc, point);
  const block = doc.blocks[safePoint.blockIndex];

  if (block.type === 'paragraph' && safePoint.kind === 'paragraph') {
    if (safePoint.offset > 0) {
      return { ...safePoint, offset: safePoint.offset - 1 };
    }
  }

  if (block.type === 'image' && safePoint.kind === 'image') {
    if (safePoint.offset === 1) {
      return { ...safePoint, offset: 0 };
    }
  }

  if (block.type === 'table' && safePoint.kind === 'table') {
    if (safePoint.offset > 0) {
      return { ...safePoint, offset: safePoint.offset - 1 };
    }

    if (safePoint.col > 0) {
      const col = safePoint.col - 1;
      return {
        ...safePoint,
        col,
        offset: block.rows[safePoint.row][col].length,
      };
    }

    if (safePoint.row > 0) {
      const row = safePoint.row - 1;
      const col = block.rows[row].length - 1;
      return {
        ...safePoint,
        row,
        col,
        offset: block.rows[row][col].length,
      };
    }
  }

  if (safePoint.blockIndex === 0) {
    return safePoint;
  }

  return getBlockEndPoint(safePoint.blockIndex - 1, doc.blocks[safePoint.blockIndex - 1]);
};

export const movePointRight = (doc: DocumentModel, point: CaretPoint): CaretPoint => {
  const safePoint = clampPoint(doc, point);
  const block = doc.blocks[safePoint.blockIndex];

  if (block.type === 'paragraph' && safePoint.kind === 'paragraph') {
    if (safePoint.offset < block.text.length) {
      return { ...safePoint, offset: safePoint.offset + 1 };
    }
  }

  if (block.type === 'image' && safePoint.kind === 'image') {
    if (safePoint.offset === 0) {
      return { ...safePoint, offset: 1 };
    }
  }

  if (block.type === 'table' && safePoint.kind === 'table') {
    const cellText = block.rows[safePoint.row][safePoint.col];

    if (safePoint.offset < cellText.length) {
      return { ...safePoint, offset: safePoint.offset + 1 };
    }

    if (safePoint.col < block.rows[safePoint.row].length - 1) {
      return { ...safePoint, col: safePoint.col + 1, offset: 0 };
    }

    if (safePoint.row < block.rows.length - 1) {
      return { ...safePoint, row: safePoint.row + 1, col: 0, offset: 0 };
    }
  }

  if (safePoint.blockIndex >= doc.blocks.length - 1) {
    return safePoint;
  }

  return getBlockStartPoint(safePoint.blockIndex + 1, doc.blocks[safePoint.blockIndex + 1]);
};

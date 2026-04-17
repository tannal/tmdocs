export type ParagraphBlock = {
  id: string;
  type: 'paragraph';
  text: string;
};

export type ImageBlock = {
  id: string;
  type: 'image';
  src: string;
  width: number;
  height: number;
  alt?: string;
};

export type TableBlock = {
  id: string;
  type: 'table';
  rows: string[][];
};

export type BlockNode = ParagraphBlock | ImageBlock | TableBlock;

export type DocumentModel = {
  blocks: BlockNode[];
};

export type ParagraphPoint = {
  blockIndex: number;
  kind: 'paragraph';
  offset: number;
};

export type ImagePoint = {
  blockIndex: number;
  kind: 'image';
  offset: 0 | 1;
};

export type TablePoint = {
  blockIndex: number;
  kind: 'table';
  row: number;
  col: number;
  offset: number;
};

export type CaretPoint = ParagraphPoint | ImagePoint | TablePoint;

export type SelectionRange = {
  anchor: CaretPoint;
  focus: CaretPoint;
};

export type RemotePresence = {
  clientId: number;
  name: string;
  color: string;
  selection: SelectionRange | null;
  connected: boolean;
};

export type CollaborationStatus = 'connecting' | 'connected' | 'disconnected';

export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TextLineLayout = {
  text: string;
  startOffset: number;
  endOffset: number;
  positions: number[];
  width: number;
  x: number;
  y: number;
  height: number;
};

export type ParagraphBlockLayout = {
  type: 'paragraph';
  blockIndex: number;
  rect: Rect;
  lines: TextLineLayout[];
};

export type ImageBlockLayout = {
  type: 'image';
  blockIndex: number;
  rect: Rect;
};

export type TableCellLayout = {
  row: number;
  col: number;
  rect: Rect;
  lines: TextLineLayout[];
};

export type TableBlockLayout = {
  type: 'table';
  blockIndex: number;
  rect: Rect;
  columnWidth: number;
  rowHeights: number[];
  cells: TableCellLayout[];
};

export type BlockLayout = ParagraphBlockLayout | ImageBlockLayout | TableBlockLayout;

export type CaretLayout = {
  point: CaretPoint;
  x: number;
  y: number;
  height: number;
};

export type LayoutSnapshot = {
  page: Rect;
  blockLayouts: BlockLayout[];
  carets: CaretLayout[];
  selectionRects: Rect[];
  contentHeight: number;
};

export type RenderFrame = {
  doc: DocumentModel;
  layout: LayoutSnapshot;
  selection: SelectionRange;
  remotes: RemotePresence[];
  focused: boolean;
  caretVisible: boolean;
  roomId: string;
};

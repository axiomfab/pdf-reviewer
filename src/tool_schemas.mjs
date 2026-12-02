/**
 * Tool definitions, UI resource constants, and schemas for the PDF Reviewer MCP App server.
 */

export const APP_RESOURCE_URI = 'ui://pdf-reviewer/viewer.html';
export const APP_RESOURCE_MIME = 'text/html;profile=mcp-app';

const ANNOTATION_TYPE_ENUM = ['note', 'text', 'area', 'highlight', 'underline', 'strikethrough', 'strike'];

const MODEL_AND_APP_VISIBILITY = {
  ui: {
    visibility: ['model', 'app'],
  },
};

const APP_ONLY_VISIBILITY = {
  ui: {
    visibility: ['app'],
  },
};

export const APP_RESOURCES = [
  {
    uri: APP_RESOURCE_URI,
    name: 'PDF Reviewer',
    description: 'Native single-file PDF.js viewer, ISO 32000 markup editor, and LaTeX review handoff surface for Antigravity App.',
    mimeType: APP_RESOURCE_MIME,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
];

export const TOOLS = [
  {
    name: 'view_pdf_file',
    title: 'PDF Reviewer',
    description: 'Host-invoked native .pdf file viewer entrypoint for Antigravity App.',
    inputSchema: {
      type: 'object',
      properties: {
        file: {
          type: 'object',
          description: 'Opaque file handle supplied by Antigravity App when opening a .pdf file.',
          properties: {
            name: { type: 'string' },
            resourceUri: { type: 'string' },
          },
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_RESOURCE_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          {
            type: 'file',
            title: 'PDF Reviewer',
            extensions: ['.pdf'],
          },
        ],
      },
    },
  },
  {
    name: 'open_pdf_reviewer',
    title: 'PDF Reviewer',
    description: 'Open PDF Reviewer in the Antigravity side panel (aux_pane) for live workspace PDF preview, oversized (>10 MiB) chunked viewing, git worktree switching, and interactive LaTeX review.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Optional relative or absolute path to a workspace PDF file to open.',
        },
        workspacePath: {
          type: 'string',
          description: 'Optional workspace root directory path.',
        },
        page: {
          type: 'integer',
          minimum: 1,
          description: 'Optional 1-based initial page number to navigate to.',
        },
      },
    },
    _meta: {
      ui: {
        resourceUri: APP_RESOURCE_URI,
        visibility: ['model', 'app'],
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          {
            type: 'aux_pane',
            title: 'PDF Reviewer',
          },
        ],
      },
    },
  },
  {
    name: 'mcp_pdf_annotations_list',
    description: 'List all ISO 32000 annotations and markups (/Highlight, /Underline, /StrikeOut, /Squiggly, /Text, /Square, /Stamp, /Ink, /FreeText) from a target PDF, optionally filtered by page number and/or annotation type.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Absolute path to the target PDF file.',
        },
        page: {
          type: 'integer',
          minimum: 1,
          description: 'Optional 1-based page number to filter annotations.',
        },
        type: {
          type: 'string',
          enum: ANNOTATION_TYPE_ENUM,
          description: 'Optional annotation type filter ("highlight", "underline", "strikethrough", "strike", "note", "text", or "area").',
        },
      },
      required: ['pdfPath'],
    },
    _meta: MODEL_AND_APP_VISIBILITY,
  },
  {
    name: 'mcp_pdf_annotations_add',
    description: 'Embed a native ISO 32000 annotation or text markup (highlight, underline, strikethrough, sticky note, or area box) into a PDF document.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Absolute path to the target PDF file.',
        },
        page: {
          type: 'integer',
          minimum: 1,
          description: '1-based page number where the annotation will be placed.',
        },
        comment: {
          type: 'string',
          description: 'Annotation or review comment text. Required for "note", "text", and "area"; optional for "highlight", "underline", "strikethrough", and "strike".',
        },
        type: {
          type: 'string',
          enum: ANNOTATION_TYPE_ENUM,
          description: 'Annotation type: "highlight", "underline", "strikethrough" (or "strike"), "note" (sticky note), "text" (highlight with comment), or "area" (bounding box).',
        },
        replacement: {
          type: 'string',
          description: 'Optional proposed replacement text when type is "strikethrough" or "strike".',
        },
        author: {
          type: 'string',
          description: 'Optional name of the comment author (e.g. "AI Reviewer", "Gemini", "Antigravity").',
        },
        selectedText: {
          type: 'string',
          description: 'Optional text snippet in the PDF document being highlighted, underlined, struck through, or cited.',
        },
        imageB64: {
          type: 'string',
          description: 'Optional base64 image data associated with the annotation.',
        },
        rect: {
          type: 'object',
          description: 'Optional bounding box {xRatio, yRatio, wRatio, hRatio} for area, note, or single-span markup position.',
        },
        textRects: {
          type: 'array',
          description: 'Optional list of normalized bounding boxes {xRatio, yRatio, wRatio, hRatio} for highlights, underlines, or strikethroughs.',
        },
        id: {
          type: 'string',
          description: 'Optional unique identifier for the annotation.',
        },
      },
      required: ['pdfPath', 'page'],
    },
    _meta: MODEL_AND_APP_VISIBILITY,
  },
  {
    name: 'mcp_pdf_annotations_modify',
    description: 'Modify an existing annotation or markup (highlight, underline, strikethrough, note, or area) in a target PDF document.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Absolute path to the target PDF file.',
        },
        commentId: {
          type: 'string',
          description: 'Unique ID of the annotation to modify.',
        },
        comment: {
          type: ['string', 'null'],
          description: 'Optional updated comment text content, or null to clear the note on a highlight/underline/strikethrough markup.',
        },
        type: {
          type: 'string',
          enum: ANNOTATION_TYPE_ENUM,
          description: 'Optional updated annotation type (e.g. convert between "highlight", "underline", and "strikethrough").',
        },
        replacement: {
          type: ['string', 'null'],
          description: 'Optional updated replacement text for strikethrough markups.',
        },
        selectedText: {
          type: ['string', 'null'],
          description: 'Optional updated text snippet associated with the annotation or markup.',
        },
        rect: {
          type: ['object', 'null'],
          description: 'Optional updated bounding box {xRatio, yRatio, wRatio, hRatio}.',
        },
        textRects: {
          type: ['array', 'null'],
          description: 'Optional updated list of bounding boxes {xRatio, yRatio, wRatio, hRatio} for markup QuadPoints.',
        },
        author: {
          type: 'string',
          description: 'Optional updated author name.',
        },
        status: {
          type: 'string',
          description: 'Optional updated status (e.g. "open", "resolved").',
        },
        page: {
          type: 'integer',
          minimum: 1,
          description: 'Optional 1-based target page number to relocate the annotation to.',
        },
      },
      required: ['pdfPath', 'commentId'],
    },
    _meta: MODEL_AND_APP_VISIBILITY,
  },
  {
    name: 'mcp_pdf_annotations_delete',
    description: 'Remove a specific annotation or markup (highlight, underline, strikethrough, note, area) from a target PDF document by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Absolute path to the target PDF file.',
        },
        commentId: {
          type: 'string',
          description: 'Unique ID of the annotation to remove.',
        },
      },
      required: ['pdfPath', 'commentId'],
    },
    _meta: MODEL_AND_APP_VISIBILITY,
  },
  {
    name: 'mcp_pdf_annotations_clear',
    description: 'Clear all annotations (or all annotations of a specific type such as highlights, underlines, or strikethroughs) from a target PDF document.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Absolute path to the target PDF file.',
        },
        type: {
          type: 'string',
          enum: ANNOTATION_TYPE_ENUM,
          description: 'Optional annotation type filter to clear only matching annotations/markups.',
        },
      },
      required: ['pdfPath'],
    },
    _meta: MODEL_AND_APP_VISIBILITY,
  },
  {
    name: 'resolve_workspace_pdf',
    title: 'Resolve Workspace PDF & Companion LaTeX Files',
    description: 'App-only helper that resolves an opaque antigravity-file:// PDF buffer (by SHA-256 digest, filename, or PDF title) to its workspace path, companion .annotations.json / .tex / .synctex.gz files, and merged annotations.',
    inputSchema: {
      type: 'object',
      properties: {
        sha256: {
          type: 'string',
          description: '64-character hex SHA-256 digest of the loaded PDF bytes.',
        },
        fileName: {
          type: 'string',
          description: 'Optional filename hint (e.g. from file.name).',
        },
        title: {
          type: 'string',
          description: 'Optional PDF /Title metadata fallback.',
        },
        byteLength: {
          type: 'integer',
          minimum: 0,
          description: 'Optional file byte length hint.',
        },
        pdfPath: {
          type: 'string',
          description: 'Optional explicit workspace PDF path (used by aux_pane picker).',
        },
        workspacePath: {
          type: 'string',
          description: 'Optional workspace root directory.',
        },
        workspaceUri: {
          type: 'string',
          description: 'Optional file:// workspace URI.',
        },
      },
    },
    _meta: APP_ONLY_VISIBILITY,
  },
  {
    name: 'save_annotations',
    title: 'Save PDF & Companion Sidecar Annotations',
    description: 'App-only helper that persists review annotations to companion .annotations.json and embeds ISO 32000 markups into the workspace PDF.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Optional workspace PDF path.',
        },
        sha256: {
          type: 'string',
          description: 'Optional SHA-256 digest when resolving or saving annotations for an opaque file URI.',
        },
        fileName: {
          type: 'string',
          description: 'Optional PDF filename hint.',
        },
        operation: {
          type: 'string',
          enum: ['sync', 'add', 'modify', 'delete', 'clear'],
          description: 'Mutation operation to perform.',
        },
        annotations: {
          type: 'array',
          description: 'Full annotations list when operation is "sync".',
        },
        annotation: {
          type: 'object',
          description: 'Single annotation payload when operation is "add".',
        },
        commentId: {
          type: 'string',
          description: 'Target annotation ID when operation is "modify" or "delete".',
        },
        updates: {
          type: 'object',
          description: 'Fields to update when operation is "modify".',
        },
        type: {
          type: 'string',
          enum: ANNOTATION_TYPE_ENUM,
          description: 'Optional type filter when operation is "clear".',
        },
        embedInPdf: {
          type: 'boolean',
          description: 'Whether to also embed ISO 32000 annotations directly in the .pdf file (default true).',
        },
        returnPdfBase64: {
          type: 'boolean',
          description: 'When true and PDF is <= 10 MiB, include updated base64 PDF bytes for optional antigravity-file:// write-back.',
        },
        workspacePath: {
          type: 'string',
        },
        workspaceUri: {
          type: 'string',
        },
      },
    },
    _meta: APP_ONLY_VISIBILITY,
  },
  {
    name: 'list_workspace_pdfs',
    title: 'List Workspace & Worktree PDFs',
    description: 'App-only helper that scans the active workspace and linked git worktrees for PDF files.',
    inputSchema: {
      type: 'object',
      properties: {
        workspacePath: { type: 'string' },
        workspaceUri: { type: 'string' },
      },
    },
    _meta: APP_ONLY_VISIBILITY,
  },
  {
    name: 'read_pdf_chunk',
    title: 'Read Workspace PDF Byte Chunk',
    description: 'App-only helper that streams bounded binary chunks (<= 768 KiB) from workspace PDFs for aux_pane viewing and oversized (>10 MiB) fallback loading.',
    inputSchema: {
      type: 'object',
      properties: {
        pdfPath: {
          type: 'string',
          description: 'Workspace-relative or absolute path to the target PDF.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description: '0-based byte offset to read from (default 0).',
        },
        length: {
          type: 'integer',
          minimum: 1,
          maximum: 786432,
          description: 'Maximum number of bytes to read (default 524288).',
        },
        workspacePath: { type: 'string' },
        workspaceUri: { type: 'string' },
      },
      required: ['pdfPath'],
    },
    _meta: APP_ONLY_VISIBILITY,
  },
];

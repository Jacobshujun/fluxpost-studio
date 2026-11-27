export const canvasWorkflowFavoriteSchemaSql = `
  CREATE TABLE IF NOT EXISTS canvas_workflow_favorites (
    account_id TEXT NOT NULL,
    workflow_id TEXT NOT NULL REFERENCES canvas_workflows(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (account_id, workflow_id)
  );
  CREATE INDEX IF NOT EXISTS idx_canvas_workflow_favorites_workflow
    ON canvas_workflow_favorites(workflow_id);
`;

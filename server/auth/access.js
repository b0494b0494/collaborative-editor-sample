export function createAccess(db) {
  const select = db.prepare(`
    SELECT CASE
      WHEN documents.owner_id = @userId THEN 'owner'
      WHEN EXISTS (SELECT 1 FROM shares WHERE document_id = documents.id AND user_id = @userId) THEN 'collaborator'
    END AS role
    FROM documents WHERE documents.id = @docId
  `);
  // 'owner', 'collaborator' or null
  return (userId, docId) => select.get({ userId, docId })?.role ?? null;
}

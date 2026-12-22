-- Reads the previous site's database (changes nothing) and prints one JSON document
-- for server/src/import.ts.
SELECT json_build_object(
  'users', (SELECT json_agg(json_build_object(
      'id', id, 'username', username, 'email', email,
      'salt', translate(encode(salt, 'base64'), E'\n', ''),
      'hash', translate(encode(hash, 'base64'), E'\n', ''),
      'created', floor(extract(epoch FROM "createdAt") * 1000)::bigint) ORDER BY id) FROM "Users"),
  'rooms', (SELECT json_agg(json_build_object(
      'name', name, 'title', title, 'visibility', visibility, 'mode', "queueMode", 'owner', "ownerId",
      'admins', "role-admin", 'mods', "role-mod", 'trusted', "role-trusted")) FROM "Rooms"),
  'uploads', (SELECT json_agg(json_build_object(
      'id', id, 'name', "originalFilename", 'ext', extension, 'size', "fileSizeBytes", 'owner', "ownerId",
      'created', floor(extract(epoch FROM "createdAt") * 1000)::bigint))
      FROM "UploadedVideos" WHERE "ownerId" IS NOT NULL AND "expiresAt" IS NULL)
);

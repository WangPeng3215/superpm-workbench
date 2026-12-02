// Keep the old entrypoint as a safe diagnostic instead of backing up the wrong database.
console.error(
  "superPM-workbench 使用 MySQL。请使用 npm run server:backup 或 npm run server:restore；安装包中直接运行 node app/apps/server/dist/server-backup-cli.js create|restore。SQLite 文件备份仅适用于 superPM-workbench-lite。",
);
process.exitCode = 1;

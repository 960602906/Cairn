import type { Migration } from '../migrate.js'

/** 合并后继续监视基准分支上 merge commit 的 CI（M8-03 扩展）。 */
export const autoFixPostMerge: Migration = {
  version: 33,
  name: 'auto-fix-post-merge',
  up(db) {
    db.exec(`
      ALTER TABLE pull_request_watches ADD COLUMN post_merge_sha TEXT;
    `)
  },
}

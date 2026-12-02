-- 保持已有迁移校验和不变；状态与需求关联独立，历史转换不代表已完成。
ALTER TABLE optimization_points DROP CHECK ck_optimization_points_0;

-- statement-breakpoint
UPDATE optimization_points SET status = 'in_progress'
WHERE status IN ('evaluating', 'converted');

-- statement-breakpoint
ALTER TABLE optimization_points ADD CONSTRAINT ck_optimization_points_0
CHECK (status IN ('pending', 'rejected', 'in_progress', 'completed', 'postponed'));

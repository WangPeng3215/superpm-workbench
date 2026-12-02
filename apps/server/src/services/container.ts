import type Database from "../db/database.js";
import {
  createMysqlDatabase,
  mysqlOptionsFromEnvironment,
} from "../db/mysql.js";
import { resolve } from "node:path";
import { defaultPaths, ensurePaths } from "../config/index.js";
import { migrateMysql } from "../db/mysql-migrate.js";
import { acquireRuntimeLease } from "../db/maintenance.js";
import { createScopedDatabase } from "../db/scope.js";
import { RequirementService } from "./requirements.js";
import { AuthService } from "./auth.js";
import { TeamManagementService } from "./team-management.js";
import { RequirementDirectoryResolver } from "./requirement-directory.js";
import { StageWorkspaceService } from "./stage-workspace.js";
import { RequirementFileService } from "./requirement-files.js";
import { IssueService } from "./issues.js";
import { ArtifactService } from "./artifacts.js";
import { RequirementProgressService } from "./requirement-progress.js";
import { DailyTaskService } from "./daily-tasks.js";
import { OnlineToolService } from "./online-tools.js";
import { MeetingService } from "./meetings.js";
import { NoteService } from "./notes.js";
import { OptimizationPointService } from "./optimization-points.js";
import { ProjectService } from "./projects.js";
import { ProjectTaskService } from "./project-tasks.js";
import { ProjectWorklogService } from "./project-worklog.js";
import { DeliveryService } from "./deliveries.js";
import { ProjectDocumentService } from "./project-documents.js";

export interface ServiceContainerOptions {
  /** Deterministic business clock for integration tests; omitted in production. */
  dailyTaskNow?: () => Date;
  databasePath?: string;
  databaseUrl?: string;
  database?: Database.Database;
  workspacePath?: string;
}

export interface ServiceContainer {
  databasePath: string;
  workspacePath: string;
  db: Database.Database;
  requirements: RequirementService;
  projects: ProjectService;
  projectTasks: ProjectTaskService;
  projectWorklog: ProjectWorklogService;
  deliveries: DeliveryService;
  projectDocuments: ProjectDocumentService;
  auth: AuthService;
  team: TeamManagementService;
  directories: RequirementDirectoryResolver;
  workspace: StageWorkspaceService;
  files: RequirementFileService;
  issues: IssueService;
  artifacts: ArtifactService;
  progress: RequirementProgressService;
  dailyTasks: DailyTaskService;
  notes: NoteService;
  onlineTools: OnlineToolService;
  meetings: MeetingService;
  optimizationPoints: OptimizationPointService;
  close(): Promise<void>;
}

export async function createServiceContainer(
  options: ServiceContainerOptions = {},
): Promise<Awaited<ServiceContainer>> {
  const defaults = defaultPaths();
  const databasePath =
    options.databasePath === ":memory:"
      ? ":memory:"
      : resolve(options.databasePath ?? defaults.databasePath);
  const workspacePath = resolve(
    options.workspacePath ?? defaults.workspacePath,
  );
  ensurePaths(databasePath, workspacePath);
  const rawDb =
    options.database ??
    createMysqlDatabase(options.databaseUrl ?? mysqlOptionsFromEnvironment());
  try {
    await migrateMysql(rawDb);
  } catch (error) {
    await rawDb.close();
    throw error;
  }
  let releaseLease: (() => Promise<void>) | undefined;
  try {
    releaseLease = await acquireRuntimeLease(rawDb);
    // 业务服务一律拿到「作用域代理」：语句在执行时按当前登录用户自动追加 user_id 条件。
    // 迁移、种子、MCP、定时补偿等系统路径不在作用域内，行为与改造前一致。
    const db = createScopedDatabase(rawDb);
    const directories = new RequirementDirectoryResolver(rawDb, workspacePath);
    // 注入目录解析器：建需与优化点转换共用 createWithWorkspace（含目录初始化）
    // 仓储层用原生连接：drizzle 生成语句并自带参数绑定，隔离条件在仓储内显式书写
    const requirements = new RequirementService(rawDb, directories, rawDb);
    const optimizationPoints = new OptimizationPointService(db, requirements);
    const auth = new AuthService(rawDb);
    await auth.ensureSeed();
    const team = new TeamManagementService(rawDb);
    await team.initialize();
    const issues = new IssueService(
      rawDb,
      requirements,
      workspacePath,
      directories,
    );
    const artifacts = new ArtifactService(
      rawDb,
      workspacePath,
      requirements,
      directories,
    );
    // 升级后清理历史遗留的 WPS/Office ~$ 临时文件索引（只删索引，不动磁盘）
    await artifacts.purgeTemporaryArtifacts();
    const projects = new ProjectService(rawDb);
    const projectTasks = new ProjectTaskService(rawDb);
    const dailyTasks = new DailyTaskService(db, {
      now: options.dailyTaskNow,
      projectTaskAccess: async (taskId, purpose) =>
        await projectTasks.assertDailyPlanAccess(taskId, purpose),
    });
    const projectWorklog = new ProjectWorklogService(
      rawDb,
      dailyTasks,
      options.dailyTaskNow,
    );
    const files = new RequirementFileService(
      rawDb,
      workspacePath,
      requirements,
      directories,
    );
    const deliveries = new DeliveryService(rawDb, files);
    const projectDocuments = new ProjectDocumentService(rawDb);
    let closed = false;
    return {
      databasePath,
      workspacePath,
      db,
      requirements,
      projects,
      projectTasks,
      projectWorklog,
      deliveries,
      projectDocuments,
      auth,
      team,
      directories,
      workspace: new StageWorkspaceService(
        rawDb,
        workspacePath,
        requirements,
        directories,
      ),
      files,
      issues,
      artifacts,
      progress: new RequirementProgressService(
        requirements,
        issues,
        artifacts,
        directories,
      ),
      dailyTasks,
      notes: new NoteService(db, dailyTasks),
      onlineTools: new OnlineToolService(db),
      meetings: new MeetingService(db),
      optimizationPoints,
      async close() {
        if (closed) return;
        closed = true;
        await releaseLease?.();
        await db.close();
      },
    };
  } catch (error) {
    await releaseLease?.();
    await rawDb.close();
    throw error;
  }
}

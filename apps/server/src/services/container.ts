import Database from "better-sqlite3";
import { resolve } from "node:path";
import { defaultPaths, ensurePaths } from "../config/index.js";
import { migrate } from "../db/migrate.js";
import { createScopedDatabase } from "../db/scope.js";
import { RequirementService } from "./requirements.js";
import { AuthService } from "./auth.js";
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
import { TodoService } from "./todos.js";
import { PersonalItemService } from "./personal-items.js";
import { OptimizationPointService } from "./optimization-points.js";
import { ProjectService } from "./projects.js";
import { ProjectTaskService } from "./project-tasks.js";
import { ProjectWorklogService } from "./project-worklog.js";
import { DeliveryService } from "./deliveries.js";
import { ProjectDocumentService } from "./project-documents.js";
import { UserPreferencesService } from "./user-preferences.js";
import { NotificationService } from "./notifications.js";
import { HomeService } from "./home.js";
import { SopService } from "./sop.js";

export interface ServiceContainerOptions {
  /** Deterministic business clock for integration tests; omitted in production. */
  dailyTaskNow?: () => Date;
  sopSessionId?: string;
  databasePath?: string;
  workspacePath?: string;
  skillRoots?: import("./sop-skill-manager.js").SkillRoots;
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
  directories: RequirementDirectoryResolver;
  workspace: StageWorkspaceService;
  files: RequirementFileService;
  issues: IssueService;
  artifacts: ArtifactService;
  progress: RequirementProgressService;
  dailyTasks: DailyTaskService;
  notes: NoteService;
  todos: TodoService;
  personalItems: PersonalItemService;
  onlineTools: OnlineToolService;
  meetings: MeetingService;
  optimizationPoints: OptimizationPointService;
  preferences: UserPreferencesService;
  notifications: NotificationService;
  home: HomeService;
  sop: SopService;
  close(): void;
}

export function createServiceContainer(
  options: ServiceContainerOptions = {},
): ServiceContainer {
  const defaults = defaultPaths();
  const databasePath =
    options.databasePath === ":memory:"
      ? ":memory:"
      : resolve(options.databasePath ?? defaults.databasePath);
  const workspacePath = resolve(
    options.workspacePath ?? defaults.workspacePath,
  );
  ensurePaths(databasePath, workspacePath);
  const rawDb = new Database(databasePath);
  try {
    migrate(rawDb, undefined, workspacePath);
  } catch (error) {
    rawDb.close();
    throw error;
  }
  // 业务服务一律拿到「作用域代理」：语句在执行时按当前登录用户自动追加 user_id 条件。
  // 迁移、种子、MCP、定时补偿等系统路径不在作用域内，行为与改造前一致。
  const db = createScopedDatabase(rawDb);
  const directories = new RequirementDirectoryResolver(rawDb, workspacePath);
  // 注入目录解析器：建需与优化点转换共用 createWithWorkspace（含目录初始化）
  // 仓储层用原生连接：drizzle 生成语句并自带参数绑定，隔离条件在仓储内显式书写
  const requirements = new RequirementService(rawDb, directories, rawDb);
  const optimizationPoints = new OptimizationPointService(db, requirements);
  const preferences = new UserPreferencesService(rawDb);
  const auth = new AuthService(rawDb);
  auth.ensureSeed();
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
  artifacts.purgeTemporaryArtifacts();
  const projects = new ProjectService(rawDb);
  const projectTasks = new ProjectTaskService(rawDb);
  const dailyTasks = new DailyTaskService(db, {
    now: options.dailyTaskNow,
    projectTaskAccess: (taskId, purpose) =>
      projectTasks.assertDailyPlanAccess(taskId, purpose),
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
  const progress = new RequirementProgressService(
    requirements,
    issues,
    artifacts,
    directories,
  );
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
    progress,
    dailyTasks,
    notes: new NoteService(db, dailyTasks),
    todos: new TodoService(rawDb),
    personalItems: new PersonalItemService(rawDb),
    onlineTools: new OnlineToolService(db),
    meetings: new MeetingService(db),
    optimizationPoints,
    preferences,
    notifications: new NotificationService(rawDb),
    home: new HomeService(rawDb, options.dailyTaskNow),
    sop: new SopService(
      rawDb,
      { requirements, artifacts, progress },
      { ...options.skillRoots, workspace: workspacePath },
      options.sopSessionId,
    ),
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

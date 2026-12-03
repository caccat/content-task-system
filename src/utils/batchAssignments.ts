export interface AssignmentTask {
  websites: string[];
  content_producer_id?: string | null;
}

export const UNASSIGNED_PRODUCER = '__unassigned__';

export function matchesProducerAssignment(assignedId: string | null | undefined, selectedId: string | undefined) {
  if (!selectedId) return true;
  if (selectedId === UNASSIGNED_PRODUCER) return !assignedId;
  return assignedId === selectedId;
}

export function validateBatchAssignmentTargets(tasks: AssignmentTask[], websiteIds: Set<string>, activeProducerIds: Set<string>) {
  if (tasks.some(task => !websiteIds.has(task.websites[0] || ''))) return '有任务未选择有效的发布网站';
  if (tasks.some(task => !activeProducerIds.has(task.content_producer_id || ''))) return '有任务未选择启用中的生成者，请在网站配置中补全';
  return null;
}

export interface BatchPlanRow {
  city: string;
  deadline: { format: (pattern: string) => string };
  promptTypeConfigs: Record<string, Array<{ websiteId: string; count: number; notes: string[]; producerId?: string }>>;
}

export function buildBatchTasks(rows: BatchPlanRow[]) {
  const tasks: Array<AssignmentTask & { city: string; quantity: number; prompt_type: string; writing_suggestions: string | null; deadline: string; status: 'pending'; created_by: '任务创建者' }> = [];
  for (const row of rows) {
    if (!row.city) continue; // 本次不创建空城市行；预览前会显式校验有配置的行。
    for (const [promptTypeId, configs] of Object.entries(row.promptTypeConfigs)) {
      for (const config of configs) {
        for (let index = 0; index < config.count; index++) {
          tasks.push({
            city: row.city,
            quantity: 1,
            websites: [config.websiteId],
            prompt_type: promptTypeId,
            writing_suggestions: config.notes[index] || null,
            deadline: row.deadline.format('YYYY-MM-DD'),
            status: 'pending',
            created_by: '任务创建者',
            content_producer_id: config.producerId || null,
          });
        }
      }
    }
  }
  return tasks;
}

export function summarizeBatchAssignments(tasks: AssignmentTask[]) {
  const websites = new Map<string, number>();
  const producers = new Map<string, number>();
  for (const task of tasks) {
    const website = task.websites[0] || '';
    const producer = task.content_producer_id || '';
    websites.set(website, (websites.get(website) || 0) + 1);
    producers.set(producer, (producers.get(producer) || 0) + 1);
  }
  const toRows = (counts: Map<string, number>) => [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return { total: tasks.length, byWebsite: toRows(websites), byProducer: toRows(producers) };
}

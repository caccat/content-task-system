export function assertReadyPublicationResult(result: {
  data: Array<{ id: string }> | null;
  error: { message: string } | null;
}): void {
  if (result.error) throw new Error(`标记已发布失败：${result.error.message}`);
  if (!result.data?.length) throw new Error('文章已不在待发布状态，本次未修改；请刷新列表后重试');
}

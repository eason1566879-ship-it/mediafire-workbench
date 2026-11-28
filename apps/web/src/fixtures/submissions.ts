import type { SubmissionBatch } from "@/lib/types";

/* 视觉样板 · 模拟数据（M1）。金额单位：人民币元（对客价）。 */
export const submissionBatches: SubmissionBatch[] = [
  {
    id: "sub_1",
    projectId: "p_1",
    name: "第1次提报",
    createdAt: "2026-10-12",
    status: "submitted",
    submittedAt: "2026-10-12",
    items: [
      {
        id: "si_1",
        opportunityId: "op_1",
        deliverableIds: ["d_1", "d_2"],
        clientPrice: 6000,
        feedback: "adjustment",
        feedbackNote: "小红书图文通过；抖音视频需调整（预算）",
        deliverableFeedback: {
          d_1: { feedback: "approved", note: "小红书图文通过" },
          d_2: { feedback: "adjustment", note: "抖音视频预算需调整" },
        },
      },
      {
        id: "si_2",
        opportunityId: "op_2",
        deliverableIds: ["d_3"],
        clientPrice: 7000,
        feedback: "pending",
      },
      {
        id: "si_3",
        opportunityId: "op_3",
        deliverableIds: ["d_4"],
        clientPrice: 5400,
        feedback: "approved",
        feedbackNote: "客户通过，按3条执行",
      },
      {
        id: "si_4",
        opportunityId: "op_4",
        deliverableIds: ["d_5"],
        clientPrice: 5000,
        feedback: "adjustment",
        feedbackNote: "希望在图文基础上加一条视频",
      },
    ],
  },
  {
    id: "sub_2",
    projectId: "p_1",
    name: "第2次提报",
    createdAt: "2026-10-14",
    status: "submitted",
    submittedAt: "2026-10-14",
    items: [
      {
        id: "si_5",
        opportunityId: "op_5",
        deliverableIds: ["d_6"],
        clientPrice: 7600,
        feedback: "pending",
      },
    ],
  },
  {
    id: "sub_3",
    projectId: "p_2",
    name: "第1次提报",
    createdAt: "2026-10-15",
    status: "draft",
    items: [
      {
        id: "si_6",
        opportunityId: "op_10",
        deliverableIds: ["d_11"],
        clientPrice: 15000,
        feedback: "pending",
      },
      {
        id: "si_7",
        opportunityId: "op_11",
        deliverableIds: ["d_12"],
        clientPrice: 98000,
        feedback: "pending",
      },
    ],
  },
];

import type { Project } from "@/lib/types";

/* 视觉样板 · 模拟数据（M1）：虚构项目与品牌 */
export const projects: Project[] = [
  {
    id: "p_1",
    name: "百雀羚冬季水润种草",
    client: "百雀羚",
    platforms: ["xiaohongshu", "douyin"],
    brief:
      "百雀羚冬季水润系列，主打深层补水、敏感肌可用。希望在小红书和抖音铺开冬季护肤种草，偏好有护肤、美妆成分讲解能力的达人，数据须真实，排除近期有负面舆情的账号。",
    totalBudget: 300000,
    perCreatorBudgetMin: 20000,
    perCreatorBudgetMax: 60000,
    targetCreatorCount: 12,
    deadline: "2026-11-20",
    status: "active",
  },
  {
    id: "p_2",
    name: "星途汽车 Q4 新车声量",
    client: "星途汽车",
    platforms: ["douyin"],
    brief:
      "星途全新 SUV 上市，抖音平台达人试驾与测评，需要汽车、男性生活、户外类达人，强调续航与智能座舱卖点。",
    totalBudget: 500000,
    perCreatorBudgetMin: 50000,
    perCreatorBudgetMax: 150000,
    targetCreatorCount: 8,
    deadline: "2026-12-05",
    status: "active",
  },
];

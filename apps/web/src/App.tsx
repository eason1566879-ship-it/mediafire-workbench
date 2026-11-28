import { Routes, Route, Navigate, useSearchParams } from "react-router-dom";
import { AppShell } from "@/components/layout/app-shell";
import {WorkbenchPage} from "@/components/rd1/workbench-page";
import {ResourcesPage} from "@/components/rd1/resources-page";
import {ResourceDetail} from "@/components/rd1/resource-detail";
import {SupplierDetail} from "@/components/rd1/supplier-detail";
import {ProjectsPage} from "@/components/rd1/projects-page";
import {ProjectPage} from "@/components/rd1/project-page";
import {CooperationPage} from "@/components/rd1/cooperation-page";
import {SettingsPage} from "@/components/rd1/settings-page";
import { legacyIntakeTarget } from "@/components/rd1/resource-return";
import {AiWorkspacePage} from "@/components/rd1/ai-workspace-page";
import ContentReviewPage from "@/components/rd1/content-review-page";
import {DirtyNavigationGuard} from "@/components/rd1/projects-page";
import {lazy,Suspense,useEffect} from 'react';
import {useQueryClient} from '@tanstack/react-query';
import {useTagResultUpdates} from './components/rd1/tag-result-updates';

const AssistantDesk=lazy(async()=>({default:(await import('@/components/rd1/assistant-desk')).AssistantDesk}));

function LegacyIntakeRedirect() {
  const [params] = useSearchParams();
  return <Navigate replace to={legacyIntakeTarget(params)} />;
}

export default function App() {
  const queryClient=useQueryClient();
  useTagResultUpdates();
  useEffect(()=>{const refresh=()=>{void queryClient.invalidateQueries({queryKey:['rd1']});};window.addEventListener('rd1-data-changed',refresh);return()=>window.removeEventListener('rd1-data-changed',refresh);},[queryClient]);
  return (
    <AppShell>
      <DirtyNavigationGuard/>
      <Routes>
        <Route path="/" element={<WorkbenchPage />} />
        <Route path="/creators" element={<Navigate to="/resources" replace />} />
        <Route path="/resources" element={<ResourcesPage />} />
        <Route path="/resources/ai" element={<AiWorkspacePage />} />
        <Route path="/assistant" element={<Suspense fallback={<p className="rd-page" role="status">正在打开 AI 工作台…</p>}><AssistantDesk /></Suspense>} />
        <Route path="/resources/content-review" element={<ContentReviewPage />} />
        <Route path="/import/*" element={<LegacyIntakeRedirect />} />
        <Route path="/resources/:creatorId" element={<ResourceDetail />} />
        <Route path="/suppliers/:supplierId" element={<SupplierDetail />} />
        <Route path="/projects" element={<ProjectsPage />} />
        <Route path="/projects/:projectId" element={<ProjectPage />} />
        <Route path="/cooperations/:cooperationId" element={<CooperationPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Routes>
    </AppShell>
  );
}

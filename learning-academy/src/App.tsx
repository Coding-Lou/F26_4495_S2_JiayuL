import { HashRouter, Route, Routes } from "react-router-dom"
import { LangProvider } from "./i18n/lang"
import { Layout } from "./components/Layout"
import { DashboardPage } from "./pages/DashboardPage"
import { ArchitecturePage } from "./pages/ArchitecturePage"
import { PathPage, ModulePage } from "./pages/PathPage"
import { LessonPage } from "./pages/LessonPage"
import { SourcePage } from "./pages/SourcePage"
import { PlaygroundPage } from "./pages/PlaygroundPage"
import { TestsPage } from "./pages/TestsPage"
import { PerfPage } from "./pages/PerfPage"
import { ProductionPage } from "./pages/ProductionPage"
import { ResumePage } from "./pages/ResumePage"
import { QuestionsPage } from "./pages/QuestionsPage"
import { MockPage } from "./pages/MockPage"
import { CoachPage } from "./pages/CoachPage"
import { FlashcardsPage } from "./pages/FlashcardsPage"
import { AssessmentPage } from "./pages/AssessmentPage"
import { PresentationPage } from "./pages/PresentationPage"
import { GlossaryPage } from "./pages/GlossaryPage"
import { ExercisesPage } from "./pages/ExercisesPage"
import { PlansPage } from "./pages/PlansPage"
import { NotFoundPage } from "./pages/NotFoundPage"

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<DashboardPage />} />
        <Route path="architecture" element={<ArchitecturePage />} />
        <Route path="path" element={<PathPage />} />
        <Route path="module/:id" element={<ModulePage />} />
        <Route path="lesson/:id" element={<LessonPage />} />
        <Route path="source" element={<SourcePage />} />
        <Route path="playground/:category" element={<PlaygroundPage />} />
        <Route path="tests" element={<TestsPage />} />
        <Route path="perf" element={<PerfPage />} />
        <Route path="production" element={<ProductionPage />} />
        <Route path="resume" element={<ResumePage />} />
        <Route path="questions" element={<QuestionsPage />} />
        <Route path="mock" element={<MockPage />} />
        <Route path="coach" element={<CoachPage />} />
        <Route path="flashcards" element={<FlashcardsPage />} />
        <Route path="assessment" element={<AssessmentPage />} />
        <Route path="presentation" element={<PresentationPage />} />
        <Route path="glossary" element={<GlossaryPage />} />
        <Route path="exercises" element={<ExercisesPage />} />
        <Route path="plans" element={<PlansPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}

export function App() {
  return (
    <LangProvider>
      <HashRouter>
        <AppRoutes />
      </HashRouter>
    </LangProvider>
  )
}

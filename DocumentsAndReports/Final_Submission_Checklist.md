# Final Submission Checklist
**Outdoor Trip Companion · Jiayu Lou · CSIS 4495, Section 002**

## Verified

- [x] GitHub `refs/heads/main` and local `main` matched at `9d4b42cb3d329f38aca28d7ebbfb960f097e043f`. This is the source revision used for the defense. The active branch is `Dev_Learning_Academy`, which differs from `main`.
- [x] The repository uses **`DocumentsAndReports/`**. The instructor also refers to `ReportsAndDocuments/`. Use the existing directory and confirm that spelling on the course submission page.
- [x] `readme.md` on `main` describes the product, architecture, Local Demo, test commands and limitations. Its Quick Start uses clone placeholders. Final Report Appendix A and the defense runbook contain the actual clone URL.
- [x] Final Report Appendix A contains installation instructions, including seed, verify and shutdown. Appendix B contains usage instructions. The revised report PDF opened at 29 pages.
- [x] A source rebuild of `main` started in a separate Compose project. The seed completed after a Keycloak restart and a retry. The stock Group Events smoke script passed **20/20** checks through nginx. `GroupEventRegistrationConcurrencyTests` passed **4/4** with real PostgreSQL and Redis Testcontainers. The independent local last-seat harness observed **3 requests, 1 confirmed booking, 2 FULL rejections, 0 available seats and 0 oversold seats**.
- [x] The defense includes eight main slides with embedded notes totaling **4:30** and four technical backup slides. The product tour and booking demo bring the schedule to **15:00** before three minutes of questions. The PDF shows fully built slides. A synthesized read took 3:53 before clicking and pauses. The notes include shorter cues for the tightest slots.
- [x] Native click builds are present in the PowerPoint. All 12 slides rendered and the click groups were imported by LibreOffice. Run Slide Show on the presenting machine to verify visual playback there. The SlidesGPT editor is useful for text and layout review.

## Before committing or submitting

- [ ] Replace the **“Insert actual screenshot before submission”** placeholder on page 15 of the revised Final Report with a Group Events capture. Add actual screenshots with captions to Appendix B (pages 27–28). The body contains authentic product screenshots already. Appendix B still needs illustrated instructions.
- [ ] After the report fixes, export the final PDF again and review the figure captions and appendix on screen. Align feature numbering in the report with the repository: Group Events is Feature 015 in source and `docs/features/`. The project capability is implemented.
- [ ] Rehearse aloud with the local app, source tabs and slide controls. The opening slide has 15 seconds. Use the short opening cue from the speaker notes if reading aloud at a slower rate. Recheck event dates and the demo realm before presenting. The live browser verified sign-in and return, event booking, My Events, cancellation, and the Plans, Memories and Gear screens. The full Planner-to-Gear-Studio walkthrough still needs a timed run on the presenting machine. Intermittent local sign-in and database recovery occurred during preflight.
- [ ] Commit the six defense files and approved revised report to `main` in **`DocumentsAndReports/`**. The revised DOCX and PDF were staged in the current feature-branch working tree and absent from `main` at verification time. Use a clean separate checkout so that work remains intact.
- [ ] Publish the reviewed commit when authorized. Check the final GitHub `main` tree and open the committed slides and report.
- [ ] As team lead, Jiayu Lou submits the approved report PDF to Blackboard. Complete the required course check-ins before and after submission and defense.

## Suggested Git commands for submission

Run this after the report is approved. The copy step creates a clean checkout on the current GitHub `main`. Review every staged path before committing.

```sh
git clone --branch main https://github.com/Coding-Lou/F26_4495_S2_JiayuL.git outdoor-defense-submission
cd outdoor-defense-submission
SOURCE="$HOME/Desktop/F26_4495_S2_JiayuL/DocumentsAndReports"
cp "$SOURCE"/Final_Presentation.{pptx,pdf} \
   "$SOURCE"/Presentation_Speaker_Notes.md \
   "$SOURCE"/Live_Demo_Runbook.md \
   "$SOURCE"/Technical_Defense_QA.md \
   "$SOURCE"/Final_Submission_Checklist.md \
   "$SOURCE"/JiayuL_FinalReport_Revised.{docx,pdf} DocumentsAndReports/

git status --short --branch
git add -- DocumentsAndReports/Final_Presentation.{pptx,pdf} \
  DocumentsAndReports/Presentation_Speaker_Notes.md \
  DocumentsAndReports/Live_Demo_Runbook.md \
  DocumentsAndReports/Technical_Defense_QA.md \
  DocumentsAndReports/Final_Submission_Checklist.md \
  DocumentsAndReports/JiayuL_FinalReport_Revised.{docx,pdf}
git diff --cached --name-status
git commit -m "docs: add final capstone defense and report"
git ls-tree --name-only HEAD:DocumentsAndReports
```

When authorized to publish, run `git push origin main`. Afterward, use `git ls-remote origin refs/heads/main` and compare that commit with `git rev-parse HEAD`.

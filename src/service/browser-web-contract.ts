// Exact native Web contract; the canonical tool registrations remain in the bridge.
export const consoleWebDomainToolNames = [
  "read_.web.browser.targets",
  "write.web.browser.bind",
  "write.web.target.open",
  "write.web.job.open",
  "read_.web.chatgpt.snapshot",
  "read_.web.page.capture",
  "read_.web.page.capture.dom",
  "read_.web.page.capture.form",
  "read_.web.page.wait",
  "read_.web.form.inspect",
  "read_.web.page.viewport",
  "read_.web.page.element.inspect",
  "write.web.page.scroll",
  "write.web.page.click",
  "read_.web.form.extract",
  "write.web.form.proposal.preview",
  "write.web.form.fill",
  "write.web.form.upload",
  "write.web.form.review.snapshot",
  "write.web.form.submit",
] as const;

// Console-owned filesystem atomic; not a Browser renderer definition.
export const consoleWebArtifactImportToolName="write.web.artifact.import" as const;

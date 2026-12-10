import type { OnboardingState } from "../preload";
import { SETUP_ORDER, setupSteps, type SetupStepId } from "./setup";

const api = window.krackloop;

type StepId = SetupStepId;

// First run: who plays the interviewer, its key, the voice, then the microphone. It only asks for
// what the app uses today: no screen recording or notification permissions.
export function startOnboarding(state: OnboardingState, done: () => void) {
  const order: StepId[] = SETUP_ORDER;
  let index = Math.max(0, order.indexOf(state.step as StepId));

  const sections = new Map(
    order.map((id) => [id, document.querySelector<HTMLElement>(`.step[data-step="${id}"]`)!]),
  );
  for (const el of document.querySelectorAll<HTMLElement>(".onboarding .step"))
    el.hidden = !order.includes(el.dataset.step as StepId);
  const progress = document.getElementById("progress")!;
  progress.replaceChildren(...order.map(() => document.createElement("li")));
  if (order.length < 2) progress.hidden = true;

  const steps = setupSteps(sections, () => advance(), state.platform);

  let current: StepId | null = null;

  function show(next: number) {
    if (current) steps[current]!.leave();
    index = next;
    current = order[index]!;
    for (const [stepId, el] of sections) {
      const at = order.indexOf(stepId);
      el.classList.toggle("is-active", at === index);
      el.classList.toggle("is-past", at < index);
      el.inert = at !== index;
    }
    [...progress.children].forEach((dot, i) => dot.classList.toggle("is-done", i <= index));
    steps[current]!.enter();
    api.onboarding.save(current);
  }

  function advance() {
    if (index < order.length - 1) return show(index + 1);
    if (current) steps[current]!.leave();
    api.onboarding.save(null, true);
    done();
  }

  for (const [id, el] of sections) {
    el.addEventListener("click", (event) => {
      if (id !== current) return;
      const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
      if (action === "next" || action === "skip") advance();
    });
  }

  show(index);
}

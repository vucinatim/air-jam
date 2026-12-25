/** Hides the garden until it is really there, and says so when it never comes. */
export const createCover = () => {
  const cover = document.querySelector<HTMLElement>("#cover")!;
  const line = cover.querySelector("p")!;
  return {
    lift: () => cover.classList.add("lifted"),
    say(message: string) {
      if (line.textContent !== message) line.textContent = message;
      cover.classList.remove("lifted");
    },
  };
};

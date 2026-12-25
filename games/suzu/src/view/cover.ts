/** Hides the garden until it is really there, and says so when it never comes. */
export const createCover = () => {
  const cover = document.querySelector<HTMLElement>("#cover")!;
  const line = cover.querySelector("p")!;
  const ways = cover.querySelector("nav")!;
  return {
    lift: () => cover.classList.add("lifted"),
    /** `stuck` offers other ways to play, where waiting would lead nowhere. */
    say(message: string, stuck = false) {
      ways.hidden = !stuck;
      if (line.textContent !== message) line.textContent = message;
      cover.classList.remove("lifted");
    },
  };
};

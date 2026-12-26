/** True in the build that runs as a Backglance plugin (see plugin/). The desktop build drops those parts. */
export const hosted = import.meta.env?.MODE === "backglance";

const form = document.querySelector("form");
const status = document.querySelector("#status");
const button = form.querySelector("button");
const messages = {
  checking: "Checking the video’s length and availability…",
  processing: "Preparing your file. Long videos may take several minutes.",
};
async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}
form.addEventListener("submit", async event => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = messages.checking;
  try {
    const { key } = await request("/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: form.querySelector("#url").value,
        format: new FormData(form).get("format"),
        authorized: form.querySelector("#permission").checked,
      }),
    });
    while (true) {
      const job = await request("/jobs/" + key);
      if (job.state === "failed") throw new Error(job.message);
      if (job.state === "ready") {
        const link = document.createElement("a");
        link.href = "/files/" + key;
        link.textContent = "Download " + key.slice(-3).toUpperCase();
        status.replaceChildren(link);
        break;
      }
      status.textContent = messages[job.state];
      await new Promise(resolve => setTimeout(resolve, 3500));
    }
  } catch (error) {
    status.textContent = error.message || "Conversion failed. Try again.";
  } finally {
    button.disabled = false;
  }
});

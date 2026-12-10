module.exports = {
  async activate(context) {
    return {
      commands: {
        async hello() {
          const previous = await context.storage.get("greetings");
          const greetings = (typeof previous === "number" ? previous : 0) + 1;
          await context.storage.update("greetings", greetings);
          await context.ui.openView({
            title: "Hello from your plugin",
            content: `Plugin: ${context.id}\nVersion: ${context.version}\nGreetings: ${greetings}`,
          });
          return { greetings };
        },
      },
    };
  },
};

aquamarine.ui.crud({
  id: "books",
  name: "Reading list",
  icon: "book",
  collection: "books",
  singular: "book",
  subtitle: (book) => book.data.author,
  filters: [
    { id: "read", label: "Status", options: [{ value: "no", label: "Unread" }, { value: "yes", label: "Read" }],
      match: (book, value) => !!book.data.read === (value === "yes") }
  ]
});

aquamarine.commands.register({
  id: "next",
  name: "Open the next book",
  async run() {
    const books = await aquamarine.records.list("books");
    const next = books.find((book) => !book.data.read);
    await aquamarine.workspace.open(`ext/reading-list/books/${next ? next.id : "new"}`);
  }
});

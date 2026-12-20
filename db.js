// On-device storage. Four tables, all keyed by book id:
//   books: title, author, cover   files: the EPUB itself   places: where you stopped reading
//   notes: bookmarks and highlights

const TABLES = ['books', 'files', 'places', 'notes'];

const ready = new Promise((resolve, reject) => {
  const request = indexedDB.open('shelf', 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    for (const name of TABLES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function run(stores, mode, work) {
  const db = await ready;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const request = work(tx);
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? request?.error);
  });
}

export const getBook = (id) => run(['books'], 'readonly', (tx) => tx.objectStore('books').get(id));
export const getFile = (id) => run(['files'], 'readonly', (tx) => tx.objectStore('files').get(id));
export const getPlace = (id) => run(['places'], 'readonly', (tx) => tx.objectStore('places').get(id));
export const setPlace = (id, place) =>
  run(['places'], 'readwrite', (tx) => tx.objectStore('places').put(place, id));

export const getNotes = (id) => run(['notes'], 'readonly', (tx) => tx.objectStore('notes').get(id));
export const setNotes = (id, notes) =>
  run(['notes'], 'readwrite', (tx) => tx.objectStore('notes').put(notes, id));

export const addBook = (book, file) => run(['books', 'files'], 'readwrite', (tx) => {
  tx.objectStore('books').put(book, book.id);
  tx.objectStore('files').put(file, book.id);
});

export const removeBook = (id) => run(TABLES, 'readwrite', (tx) => {
  for (const name of TABLES) tx.objectStore(name).delete(id);
});

export async function listBooks() {
  const books = await run(['books'], 'readonly', (tx) => tx.objectStore('books').getAll());
  const places = await Promise.all(books.map((b) => getPlace(b.id)));
  return books
    .map((book, i) => ({ ...book, place: places[i] }))
    .sort((a, b) => (b.place?.at ?? b.added) - (a.place?.at ?? a.added));
}

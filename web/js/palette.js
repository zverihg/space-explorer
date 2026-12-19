// Shared colors, labels and icons for every file category (stars).

export const CATEGORY_META = {
  folder: {
    label: "Папка",
    color: "#ffd166",
    icon: "folder",
    hint: "Золотая звезда с орбитой — папка. Двойной клик — войти внутрь.",
  },
  image: {
    label: "Изображение",
    color: "#ff6fd8",
    icon: "image",
    hint: "Розовая звезда — изображение.",
  },
  video: {
    label: "Видео",
    color: "#ff5f7e",
    icon: "video",
    hint: "Алая звезда — видеофайл.",
  },
  audio: {
    label: "Аудио",
    color: "#b388ff",
    icon: "audio",
    hint: "Фиолетовая звезда — аудиофайл.",
  },
  document: {
    label: "Документ",
    color: "#6fb8ff",
    icon: "document",
    hint: "Голубая звезда — документ или текст.",
  },
  code: {
    label: "Код",
    color: "#4ff0b7",
    icon: "code",
    hint: "Изумрудная звезда — исходный код или конфиг.",
  },
  archive: {
    label: "Архив",
    color: "#ff9f43",
    icon: "archive",
    hint: "Оранжевая звезда — архив.",
  },
  executable: {
    label: "Программа",
    color: "#ff6b6b",
    icon: "executable",
    hint: "Красная звезда — программа или системный файл.",
  },
  model: {
    label: "3D-модель",
    color: "#35dfe8",
    icon: "model",
    hint: "Бирюзовая звезда — 3D-модель.",
  },
  disk: {
    label: "Образ диска",
    color: "#97a8ff",
    icon: "disk",
    hint: "Синяя звезда — образ диска.",
  },
  other: {
    label: "Файл",
    color: "#c3d3ff",
    icon: "file",
    hint: "Звезда белого света — файл другого типа.",
  },
};

export function categoryMeta(category) {
  return CATEGORY_META[category] || CATEGORY_META.other;
}

export function categoryColor(category) {
  return categoryMeta(category).color;
}

export const ACCENT_SWATCHES = [
  "#f472d0",
  "#a78bfa",
  "#4fc3ff",
  "#34e3b0",
  "#ffb454",
  "#ff7a8a",
  "#facc15",
  "#7dd3fc",
];

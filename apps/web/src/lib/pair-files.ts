const IMAGE_EXTENSION = /\.(?:heic|heif|jpe?g|png|webp)$/

// A phone or a Mac can change the case, the way an accent is written and the kind of image.
function comparedName(name: string): string {
  const plain = name.normalize('NFC').toLowerCase().trim()
  return plain.replace(IMAGE_EXTENSION, '.image')
}

export const isSameFileName = (a: string, b: string): boolean => comparedName(a) === comparedName(b)

function groupByName<T>(items: T[], nameOf: (item: T) => string): Map<string, number[]> {
  const groups = new Map<string, number[]>()
  items.forEach((item, index) => {
    const name = comparedName(nameOf(item))
    groups.set(name, [...(groups.get(name) ?? []), index])
  })
  return groups
}

/** Pairs a file with an expense only when no other file and no other expense has that name. */
export function pairFiles(
  files: { name: string }[],
  waiting: { id: string; file_name: string }[],
): { paired: Map<number, string>; unpaired: number[] } {
  const filesByName = groupByName(files, (file) => file.name)
  const waitingByName = groupByName(waiting, (expected) => expected.file_name)
  const paired = new Map<number, string>()
  const unpaired: number[] = []
  files.forEach((file, index) => {
    const name = comparedName(file.name)
    const matches = waitingByName.get(name) ?? []
    if (matches.length === 1 && filesByName.get(name)?.length === 1) {
      paired.set(index, waiting[matches[0]].id)
    } else {
      unpaired.push(index)
    }
  })
  return { paired, unpaired }
}

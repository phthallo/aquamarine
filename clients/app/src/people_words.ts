// Relation words and short names of people, small enough for the note editor
// to load.

export const RELATIONS: Record<string, string> = {
  mum: "mother", mom: "mother", mam: "mother", mother: "mother", dad: "father", father: "father",
  sis: "sister", sister: "sister", sisters: "sister", bro: "brother", brother: "brother", brothers: "brother",
  sibling: "sibling", siblings: "sibling", parent: "parent", parents: "parent",
  bf: "boyfriend", boyfriend: "boyfriend", gf: "girlfriend", girlfriend: "girlfriend",
  wife: "wife", husband: "husband", partner: "partner", partners: "partner", spouse: "spouse",
  son: "son", sons: "son", daughter: "daughter", daughters: "daughter",
  kid: "child", kids: "child", child: "child", children: "child",
  nan: "grandmother", nana: "grandmother", gran: "grandmother", granny: "grandmother", grandma: "grandmother", grandmother: "grandmother",
  grandad: "grandfather", granddad: "grandfather", grandpa: "grandfather", grandfather: "grandfather",
  aunt: "aunt", auntie: "aunt", uncle: "uncle", cousin: "cousin", cousins: "cousin", niece: "niece", nephew: "nephew",
  friend: "friend", friends: "friend", mate: "friend", bestie: "best friend",
  coworker: "coworker", coworkers: "coworker", colleague: "coworker", colleagues: "coworker", workmate: "coworker",
  flatmate: "flatmate", roommate: "roommate", housemate: "housemate",
  neighbour: "neighbour", neighbor: "neighbor", boss: "boss", manager: "manager"
};

const NICKNAMES: Record<string, string> = {
  bill: "william", will: "william", bob: "robert", rob: "robert", liz: "elizabeth", beth: "elizabeth",
  kate: "katherine", katie: "katherine", jim: "james", mike: "michael", tom: "thomas", dave: "david",
  chris: "christopher", alex: "alexander", nick: "nicholas", steve: "stephen", jen: "jennifer", sue: "susan"
};

// "Sam" or "Sammy" for "Samantha".
export function shortFor(name: string, full: string) {
  if (name === full) return false;
  if (NICKNAMES[name] === full) return true;
  const stem = name.replace(/(?:ie|ey|y)$/, "").replace(/(.)\1$/, "$1");
  return stem.length >= 3 && full.startsWith(stem);
}

let generation = 0;

/**
 * Changes whenever the stores are emptied for another account. Read it before
 * starting a request and compare it before storing the answer: the person who
 * asked may have signed out since.
 */
export function accountGeneration() {
    return generation;
}

export function startNewAccountGeneration() {
    generation += 1;
}

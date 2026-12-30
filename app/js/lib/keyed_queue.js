/**
 * Runs the tasks given for one key one at a time, in the order given. A task
 * that fails does not stop the ones after it. Tasks for different keys run
 * independently.
 */
export default function keyedQueue() {
    var tails = new Map();

    function ignore() {}

    function run(key, task) {
        var result = (tails.get(key) || Promise.resolve()).then(task);
        var tail = result.then(ignore, ignore);
        tails.set(key, tail);
        tail.then(function() {
            if (tails.get(key) === tail) {
                tails.delete(key);
            }
        });
        return result;
    }

    run.busy = function(key) {
        return tails.has(key);
    };

    return run;
}

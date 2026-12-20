# Follow-up comparison

The first linked model lost three complete loops on the 44 reserve tracks even as chorus duration F1 rose. That result motivated a second experiment. Those recordings are excluded from the second experiment and from decisions between variants.

Use the span selector as soft evidence, with its coefficients learned from out-of-fold v6 scores. For each candidate start and end take the highest predicted probability of a good whole loop using that edge. Half the bar network's dedicated start/end evidence comes from those maxima (scale 6). Apply a soft 0.75 transition score only when the name actually changes into or out of chorus. Keep the first model's duration and rare-role settings. Keep the three linked seeds. This configuration scored 63.5% for loops and 73.4% for known time on the original development fold. More weight on the phrase classifier reduced accuracy there. No further tuning on the 44.

Use three new fits holding out folds 0, 1 and 2 in turn. Evaluate each of the 371 tracks once with no in-fold training, pooling counts across fits. These songs have historical exposure and contributed to development **training**. They were not the fold used for comparing decoder settings. Report uncertainty from paired song draws conditional on these fits, without treating these as 371 fresh examples.

Use all nine remaining eligible recordings from the same metadata selection as a final directional check. Exclude all their normalized primary artists too, leaving 558 training recordings. Four of nine songs have the same primary credit. Report separately. Compare to guided, v6 and the original joint model refit on identical data. Preserve the first report even if the follow-up fails.
